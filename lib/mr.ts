// Every rule of the Material Requests module lives here, so the pages cannot get around it.
// Functions take a Ctx (current company + person) and either succeed or throw MrError with a plain message.
import { checkGps, gpsText, validLatLng, type GpsIn } from "./geo";
import { AUTO_SETTINGS } from "./automation";
import { all, one, run, tx, val, hashPassword } from "./db";
import {
  type Ctx, fail, canManage, keepsSite, poCanEdit, canApproveRequests, canDecidePo, canLogPayment, canSettings, isStoreKeeper,
  getRequest, getLines, getLine, getPo, getPoLines, requestStatus, requestRef, freeStock, balance, setting, toolLimit, COMMITTED_LINE, FINAL_LINE,
  CLOSE_IN_STORE, PO_OUT, canUploadProforma, positionOf,
} from "./queries";
import { replaceLinks } from "./mail";
import {
  notifyLowStock, notifyPaid, notifyPartDelivery, notifyPoDecided, notifyPoForApproval, notifyPoToAccounts, notifyPoToSupplier, notifyProforma,
  notifyRequestDecided, notifyRequestForApproval, notifyStockCheck,
} from "./notify";
import { PAGES, ROLE_PAGES, UNITS, money, qtyFmt, ROLES } from "./shared";
import { now, today, year } from "./time";

export type Result = { id?: number; notice?: string; next?: string };

// ---------- small helpers ----------
const s = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());
const n = (v: unknown) => {
  const x = Number(s(v));
  return Number.isFinite(x) ? x : NaN;
};
const isManager = (ctx: Ctx) => canManage(ctx.who);

export function log(ctx: Ctx, entity: string, entityId: number | null, ref: string, action: string, extra: { note?: string; field?: string; old?: unknown; new?: unknown } = {}) {
  run(
    "INSERT INTO mr_history (company_id, entity, entity_id, ref, action, field, old_value, new_value, note, user_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ctx.cid, entity, entityId, ref, action, extra.field ?? null,
    extra.old === undefined ? null : s(extra.old), extra.new === undefined ? null : s(extra.new), extra.note ?? null, ctx.who.id, now(),
  );
}

/** Numbers are shared across companies, so a number never repeats anywhere, and never reused. */
export function nextNumber(key: string): string {
  run("INSERT INTO mr_sequences (key, value) VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET value = value + 1", key);
  const v = Number(val("SELECT value FROM mr_sequences WHERE key=?", key));
  return `${key}-${String(v).padStart(4, "0")}`;
}

function siteOf(ctx: Ctx, siteId: number) {
  const site = one<any>("SELECT * FROM mr_sites WHERE id=? AND company_id=?", siteId, ctx.cid);
  if (!site) fail("Choose a project, building or yard of this company.");
  return site;
}

/** When a line is saved, try to match it to an existing stock item by description and unit. */
function matchItem(cid: number, description: string, unit: string, tool = 0): number | null {
  return val<number>("SELECT id FROM mr_items WHERE company_id=? AND hidden=0 AND lower(trim(name))=lower(trim(?)) AND unit=? ORDER BY is_tool=? DESC, id LIMIT 1", cid, description, unit, tool) ?? null;
}

/** Is this a tool? A name on the Stock list decides for itself (cement is never a loan); anything else is what the requester chose. */
function toolKind(cid: number, description: string, chosen: number): number {
  const kinds = all<any>("SELECT DISTINCT is_tool FROM mr_items WHERE company_id=? AND hidden=0 AND lower(trim(name))=lower(trim(?))", cid, description);
  return kinds.length === 1 ? Number(kinds[0].is_tool) : chosen;
}
const typeOf = (kinds: number[]) => (kinds.every((k) => k) ? "tool" : kinds.some((k) => k) ? "mixed" : "material");

function ensureItem(ctx: Ctx, line: any): number {
  if (line.item_id) return line.item_id;
  let id = matchItem(ctx.cid, line.description, line.unit, line.is_tool);
  if (!id) {
    const tool = line.is_tool ? 1 : 0;
    id = run("INSERT INTO mr_items (company_id, name, unit, created_at, is_tool) VALUES (?,?,?,?,?)", ctx.cid, line.description, line.unit, now(), tool).id;
    log(ctx, "stock", id, line.description, "Stock item created", { note: `From ${line.req_number || "request"} line${tool ? " · tool/equipment" : ""}` });
  }
  run("UPDATE mr_request_lines SET item_id=? WHERE id=?", id, line.id);
  return id;
}

// Items whose stock changed in the current step; checked for "running low" once the step is saved.
const touched = new Map<number, string>();

function ledger(ctx: Ctx, itemId: number, siteId: number, movement: string, qty: number, reason: string, ref?: { type: string; id: number; lineId?: number }) {
  if (!touched.has(itemId)) touched.set(itemId, reason);
  run(
    "INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, ref_type, ref_id, request_line_id, user_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ctx.cid, itemId, siteId, movement, qty, reason, ref?.type ?? null, ref?.id ?? null, ref?.lineId ?? null, ctx.who.id, now(),
  );
}

/**
 * Runs a step that changes stock, then (after it is saved) emails the request approvers about any item that has
 * just reached its reorder level. Each item alerts once; the flag clears when stock goes back above the level.
 */
function stockTx(ctx: Ctx, fn: () => Result): Result {
  touched.clear();
  try {
    const r = tx(fn);
    const notes: string[] = [];
    for (const [itemId, cause] of touched) {
      const item = one<any>("SELECT * FROM mr_items WHERE id=?", itemId);
      if (!item) continue;
      const stores = all<any>(
        `SELECT s.store_name, SUM(l.qty) qty FROM mr_stock_ledger l JOIN mr_sites s ON s.id=l.site_id WHERE l.item_id=? GROUP BY l.site_id ORDER BY s.id`, itemId,
      ).map((x) => ({ store_name: x.store_name, qty: Number(x.qty) }));
      const total = stores.reduce((t, x) => t + x.qty, 0);
      const low = Number(item.reorder_level) > 0 && total <= Number(item.reorder_level) + 1e-9;
      if (low && !item.low_alert_at && !item.hidden) {
        run("UPDATE mr_items SET low_alert_at=? WHERE id=?", now(), itemId);
        log(ctx, "stock", itemId, item.name, "Running low", { note: `${qtyFmt(total)} ${item.unit} left, reorder level ${qtyFmt(item.reorder_level)}` });
        notes.push(`${item.name} is running low (${qtyFmt(total)} ${item.unit} left). ${notifyLowStock(ctx.cid, item, stores.filter((x) => Math.abs(x.qty) > 1e-9), cause, ctx.who)}`);
      } else if (!low && item.low_alert_at) {
        run("UPDATE mr_items SET low_alert_at=NULL WHERE id=?", itemId);
      }
    }
    return notes.length ? { ...r, notice: [r.notice, ...notes].filter(Boolean).join(" ") } : r;
  } finally {
    touched.clear();
  }
}

// =====================================================================================
// Requests: draft, submit
// =====================================================================================
export type HeaderIn = {
  site_id: unknown; type: unknown; required_by: unknown; delivery_location?: unknown; notes?: unknown; requester_role?: unknown;
  vehicle_type?: unknown; offloading_method?: unknown; offloading_crew?: unknown; access_checked?: unknown; storage_location?: unknown;
};
export type LineIn = {
  description: unknown; unit: unknown; qty: unknown; est_price: unknown; location_of_use?: unknown; purpose?: unknown;
  has_expiry?: unknown; shelf_life?: unknown; storage_condition?: unknown; expiry_risk?: unknown;
  /** Only read on a Material + Tools request. */
  is_tool?: unknown;
};

function cleanHeader(ctx: Ctx, h: HeaderIn) {
  const site = siteOf(ctx, n(h.site_id));
  if (!site.active) fail("That project/store is not active.");
  const type = ["tool", "mixed"].includes(s(h.type)) ? s(h.type) : "material";
  const required_by = s(h.required_by).replace("T", " ");
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(required_by)) fail("Required by (date and time) is required.");
  return {
    site_id: site.id as number, type, required_by: required_by.slice(0, 16), delivery_location: s(h.delivery_location), notes: s(h.notes),
    requester_role: s(h.requester_role), vehicle_type: s(h.vehicle_type), offloading_method: s(h.offloading_method),
    offloading_crew: s(h.offloading_crew), access_checked: s(h.access_checked) === "yes" ? "yes" : s(h.access_checked) === "no" ? "no" : "",
    storage_location: s(h.storage_location),
  };
}

const yes = (v: unknown) => (["1", "true", "on", "yes"].includes(s(v)) ? 1 : 0);

function cleanLine(l: LineIn, i: number) {
  const description = s(l.description);
  const unit = s(l.unit);
  const qty = n(l.qty);
  const est = s(l.est_price) === "" ? 0 : n(l.est_price); // optional: the requester does not price; 0 = filled from the last LPO price
  const at = `Line ${i + 1}`;
  if (!description) fail(`${at}: item description is required.`);
  if (!UNITS.includes(unit)) fail(`${at}: choose a unit.`);
  if (!(qty > 0)) fail(`${at}: quantity must be above 0.`);
  if (!(est >= 0)) fail(`${at}: estimated unit price cannot be negative.`);
  const has_expiry = yes(l.has_expiry);
  return {
    description, unit, qty, est_price: est, location_of_use: s(l.location_of_use), purpose: s(l.purpose), has_expiry, is_tool: yes(l.is_tool),
    shelf_life: has_expiry ? s(l.shelf_life) : "", storage_condition: has_expiry ? s(l.storage_condition) : "", expiry_risk: has_expiry ? s(l.expiry_risk) : "",
  };
}

/** Last price paid for this item (or the same description) on an LPO of the company; 0 when never bought. */
function lastPrice(cid: number, itemId: number | null, description: string): number {
  return Number(val(
    `SELECT pl.unit_price FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id
     WHERE p.company_id=? AND p.status NOT IN ('draft','rejected','cancelled') AND pl.unit_price>0 AND (pl.item_id=? OR lower(trim(pl.description))=lower(trim(?)))
     ORDER BY pl.id DESC LIMIT 1`, cid, itemId ?? -1, description) ?? 0);
}

function insertLines(ctx: Ctx, requestId: number, lines: ReturnType<typeof cleanLine>[]) {
  lines.forEach((l, i) => {
    const itemId = matchItem(ctx.cid, l.description, l.unit, l.is_tool);
    const price = l.est_price > 0 ? l.est_price : lastPrice(ctx.cid, itemId, l.description);
    run(
      `INSERT INTO mr_request_lines (request_id, line_no, description, unit, qty, est_price, location_of_use, purpose, has_expiry, shelf_life, storage_condition, expiry_risk, item_id, is_tool, status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'draft')`,
      requestId, i + 1, l.description, l.unit, l.qty, price, l.location_of_use, l.purpose, l.has_expiry, l.shelf_life, l.storage_condition, l.expiry_risk,
      itemId, l.is_tool,
    );
  });
}

/** Save a draft (new when id is null). Only the person who raised it, or a manager, can edit it. */
export function saveDraft(ctx: Ctx, id: number | null, header: HeaderIn, linesIn: LineIn[]): Result {
  const h = cleanHeader(ctx, header);
  const lines = linesIn.filter((l) => s(l.description) || s(l.qty) || s(l.est_price)).map(cleanLine)
    .map((l) => ({ ...l, is_tool: toolKind(ctx.cid, l.description, h.type === "mixed" ? l.is_tool : h.type === "tool" ? 1 : 0) }));
  if (lines.length) h.type = typeOf(lines.map((l) => l.is_tool)); // what is really on it
  return tx(() => {
    if (id) {
      const req = getRequest(id, ctx.cid) || fail("Request not found.");
      if (!req.is_draft) fail("Only a draft can be edited this way. Use Amend on a line instead.");
      if (req.requested_by !== ctx.who.id && !isManager(ctx)) fail("Only the person who raised this draft, or a manager, can edit it.");
      h.requester_role = positionOf(ctx.cid, req.requested_by); // from the requester's account, not typed
      run(
        `UPDATE mr_requests SET site_id=?, type=?, required_by=?, delivery_location=?, notes=?, requester_role=?, vehicle_type=?, offloading_method=?,
         offloading_crew=?, access_checked=?, storage_location=? WHERE id=?`,
        h.site_id, h.type, h.required_by, h.delivery_location, h.notes, h.requester_role, h.vehicle_type, h.offloading_method, h.offloading_crew, h.access_checked, h.storage_location, id,
      );
      run("DELETE FROM mr_request_lines WHERE request_id=?", id);
      insertLines(ctx, id, lines);
      log(ctx, "request", id, `Draft #${id}`, "Draft saved", { note: `${lines.length} line(s)` });
      return { id };
    }
    h.requester_role = positionOf(ctx.cid, ctx.who.id); // from the account, not typed
    const newId = run(
      `INSERT INTO mr_requests (company_id, site_id, type, required_by, delivery_location, notes, requester_role, vehicle_type, offloading_method, offloading_crew,
       access_checked, storage_location, is_draft, requested_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
      ctx.cid, h.site_id, h.type, h.required_by, h.delivery_location, h.notes, h.requester_role, h.vehicle_type, h.offloading_method, h.offloading_crew,
      h.access_checked, h.storage_location, ctx.who.id, now(),
    ).id;
    insertLines(ctx, newId, lines);
    log(ctx, "request", newId, `Draft #${newId}`, "Draft created", { note: `${lines.length} line(s)` });
    return { id: newId };
  });
}

/** Submit: gives the request its number MRF-[SITE]-[YYYY]-[0001] and sends every line straight to the stock check (no approval yet). */
export function submitRequest(ctx: Ctx, id: number): Result {
  const r = tx(() => {
    const req = getRequest(id, ctx.cid) || fail("Request not found.");
    if (!req.is_draft) fail("This request was already submitted.");
    if (req.requested_by !== ctx.who.id && !isManager(ctx)) fail("Only the person who raised this draft, or a manager, can submit it.");
    const lines = getLines(id);
    if (!lines.length) fail("Add at least one line before submitting.");
    if (!req.required_by) fail("Required by (date and time) is required to submit.");
    const number = nextNumber(`MRF-${req.site_code}-${year()}`);
    run("UPDATE mr_requests SET number=?, is_draft=0, submitted_at=? WHERE id=?", number, now(), id);
    // approved_qty carries the quantity through the stock check; the approver can still lower it for what has to be bought.
    run("UPDATE mr_request_lines SET status='approved_stock_check', approved_qty=qty WHERE request_id=?", id);
    log(ctx, "request", id, number, "Submitted", { note: `${lines.length} line(s) sent to the store for a stock check` });
    return number;
  });
  const notice = notifyStockCheck(ctx.cid, id, false, ctx.who);
  return { id, notice: `Submitted as ${r}. ${notice}` };
}

// =====================================================================================
// Approval (mr_approve)
// =====================================================================================
export type Decision = { line_id: number; action: "approve" | "reject" | "skip"; qty?: unknown; reason?: unknown };

export function approve(ctx: Ctx, requestId: number, decisions: Decision[], via = "app"): Result {
  const out = tx(() => {
    const req = getRequest(requestId, ctx.cid) || fail("Request not found.");
    const limit = toolLimit(ctx.cid, req, getLines(requestId));
    if (limit.needs && !canDecidePo(ctx.cid, ctx.who)) fail(`Tool/equipment worth AED ${money(limit.threshold)} or more needs the purchase approver's approval.`);
    if (!limit.needs && !canApproveRequests(ctx.who)) fail("Only someone with the Request approver role can approve. Being Owner or Admin is not enough on its own.");
    if (req.is_draft) fail("A draft cannot be approved.");
    if (req.requested_by === ctx.who.id && setting(ctx.cid, "allow_self_approve") !== "1") fail("You cannot approve a request you raised.");
    const lines = new Map(getLines(requestId).map((l) => [l.id, l]));
    const done: string[] = [];
    for (const d of decisions) {
      if (d.action === "skip") continue;
      const l = lines.get(Number(d.line_id));
      if (!l) fail("That line is not on this request.");
      if (l.status !== "pending_approval") fail(`Line ${l.line_no} is not pending approval.`);
      if (d.action === "approve") {
        const q = s(d.qty) === "" ? Number(l.qty) : n(d.qty);
        if (!(q > 0)) fail(`Line ${l.line_no}: approved quantity must be above 0.`);
        if (q > Number(l.qty)) fail(`Line ${l.line_no}: you may approve less than asked, never more (asked ${qtyFmt(l.qty)}).`);
        run("UPDATE mr_request_lines SET status='to_buy', approved_qty=?, approved_by=?, approved_at=?, to_buy_at=?, to_buy_reminded_at=NULL, reject_reason=NULL WHERE id=?", q, ctx.who.id, now(), now(), l.id);
        const what = q < Number(l.qty) ? `Approved to buy ${qtyFmt(q)} of ${qtyFmt(l.qty)}` : `Approved to buy ${qtyFmt(q)}`;
        log(ctx, "request", requestId, req.number, `Line ${l.line_no} ${what.toLowerCase()}`, { note: `${l.description}${via !== "app" ? ` (by ${via})` : ""}` });
        done.push(`Line ${l.line_no} (${l.description}): ${what} ${l.unit}`);
      } else if (d.action === "reject") {
        const reason = s(d.reason);
        run("UPDATE mr_request_lines SET status='rejected', approved_by=?, approved_at=?, reject_reason=? WHERE id=?", ctx.who.id, now(), reason || null, l.id);
        log(ctx, "request", requestId, req.number, `Line ${l.line_no} rejected`, { note: `${l.description}${reason ? ` — ${reason}` : ""}${via !== "app" ? ` (by ${via})` : ""}` });
        done.push(`Line ${l.line_no} (${l.description}): Rejected${reason ? ` — ${reason}` : ""}`);
      }
    }
    if (!done.length) fail("Choose approve or reject for at least one line.");
    if (!getLines(requestId).some((l) => l.status === "pending_approval")) replaceLinks("request", requestId);
    return done;
  });
  const notice = notifyRequestDecided(ctx.cid, requestId, out, ctx.who);
  const approved = getLines(requestId).some((l) => l.status === "to_buy");
  const req = getRequest(requestId, ctx.cid);
  // Approved lines are ready for an LPO: someone who can raise one goes straight to it.
  const next = approved && poCanEdit(ctx.who) ? `po:${req.site_id}` : "";
  return { id: requestId, notice: `${out.length} line(s) decided.${approved ? " Next: raise the LPO." : ""} ${notice}`, next };
}

// =====================================================================================
// Amend, cancel, delete
// =====================================================================================
const AMENDABLE = ["approved_stock_check", "pending_approval", "to_buy", "in_stock"];

export function amendLine(ctx: Ctx, lineId: number, changes: { description?: unknown; unit?: unknown; qty?: unknown; est_price?: unknown; location_of_use?: unknown; purpose?: unknown }, reasonIn: unknown): Result {
  const reason = s(reasonIn);
  const res = tx(() => {
    const l = getLine(lineId, ctx.cid) || fail("Line not found.");
    if (l.is_draft) fail("Edit the draft instead.");
    if (l.requested_by !== ctx.who.id && !isManager(ctx)) fail("Only the requester or a manager can amend a line.");
    if (!AMENDABLE.includes(l.status)) fail("This line can no longer be amended.");
    if (!reason) fail("A reason is required to amend a line.");
    const next = {
      description: changes.description === undefined ? l.description : s(changes.description),
      unit: changes.unit === undefined ? l.unit : s(changes.unit),
      qty: changes.qty === undefined ? Number(l.qty) : n(changes.qty),
      est_price: changes.est_price === undefined ? Number(l.est_price) : n(changes.est_price),
      location_of_use: changes.location_of_use === undefined ? l.location_of_use ?? "" : s(changes.location_of_use),
      purpose: changes.purpose === undefined ? l.purpose ?? "" : s(changes.purpose),
    };
    if (!next.description) fail("Item description is required.");
    if (!UNITS.includes(next.unit)) fail("Choose a unit.");
    if (!(next.qty > 0)) fail("Quantity must be above 0.");
    if (!(next.est_price >= 0)) fail("Estimated unit price cannot be negative.");
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => String(next[k] ?? "") !== String(l[k] ?? ""));
    if (!changed.length) fail("Nothing was changed.");
    const backToApproval = changed.some((k) => ["description", "unit", "qty"].includes(k));
    for (const k of changed) log(ctx, "request", l.request_id, l.req_number, `Line ${l.line_no} amended`, { field: k, old: l[k], new: next[k], note: reason });
    run(
      "UPDATE mr_request_lines SET description=?, unit=?, qty=?, est_price=?, location_of_use=?, purpose=? WHERE id=?",
      next.description, next.unit, next.qty, next.est_price, next.location_of_use, next.purpose, lineId,
    );
    if (backToApproval) {
      // Back to the start of the flow: the store checks stock again, and only what is then missing needs approval to buy.
      const kind = changed.includes("description") ? toolKind(ctx.cid, next.description, l.is_tool) : l.is_tool;
      run(
        `UPDATE mr_request_lines SET status='approved_stock_check', approved_qty=?, approved_by=NULL, approved_at=NULL, stock_qty=NULL,
         stock_checked_by=NULL, stock_checked_at=NULL, to_buy_at=NULL, to_buy_reminded_at=NULL, item_id=?, is_tool=? WHERE id=?`,
        next.qty, matchItem(ctx.cid, next.description, next.unit, kind), kind, lineId,
      );
      if (kind !== l.is_tool) run("UPDATE mr_requests SET type=? WHERE id=?", typeOf(getLines(l.request_id).map((x) => x.is_tool)), l.request_id);
      log(ctx, "request", l.request_id, l.req_number, `Line ${l.line_no} sent back to the stock check`, { note: "Quantity, item or unit changed: stock check and approval cleared" });
    }
    return { requestId: l.request_id as number, backToApproval };
  });
  const notice = res.backToApproval ? notifyStockCheck(ctx.cid, res.requestId, true, ctx.who) : "";
  return { id: res.requestId, notice: res.backToApproval ? `Line sent back to the store for a new stock check. ${notice}` : "Line amended; stock check and approval kept." };
}

export function cancelRequest(ctx: Ctx, requestId: number, reasonIn: unknown): Result {
  const reason = s(reasonIn);
  return tx(() => {
    const req = getRequest(requestId, ctx.cid) || fail("Request not found.");
    if (req.requested_by !== ctx.who.id && !isManager(ctx)) fail("Only the requester or a manager can cancel.");
    if (req.is_draft) fail("A draft is deleted, not cancelled.");
    if (req.closed_at || req.cancelled_at) fail("This request is already closed or cancelled.");
    if (!reason) fail("A reason is required to cancel.");
    const lines = getLines(requestId);
    if (lines.length && lines.every((l) => l.status === "rejected")) fail("Every line was rejected, so the request is already finished.");
    if (lines.some((l) => COMMITTED_LINE.includes(l.status))) fail("Something on this request was already bought, delivered or issued, so it cannot be cancelled.");
    run("UPDATE mr_request_lines SET status='cancelled' WHERE request_id=? AND status NOT IN ('rejected','cancelled')", requestId);
    run("UPDATE mr_requests SET cancelled_at=?, cancel_reason=? WHERE id=?", now(), reason, requestId);
    replaceLinks("request", requestId);
    log(ctx, "request", requestId, req.number, "Cancelled", { note: reason });
    return { id: requestId, notice: `${req.number} cancelled.` };
  });
}

export function deleteRequest(ctx: Ctx, requestId: number, reasonIn: unknown): Result {
  const reason = s(reasonIn);
  return tx(() => {
    const req = getRequest(requestId, ctx.cid) || fail("Request not found.");
    const lines = getLines(requestId);
    const ref = requestRef(req);
    const waiting = lines.every((l) => ["draft", "approved_stock_check", "pending_approval", "rejected"].includes(l.status));
    const ownEarly = req.requested_by === ctx.who.id && (req.is_draft || (waiting && !req.cancelled_at));
    const onPo = Number(val(`SELECT COUNT(*) FROM mr_po_lines WHERE request_line_id IN (SELECT id FROM mr_request_lines WHERE request_id=?)`, requestId)) > 0;
    const issued = lines.some((l) => l.issued_qty || ["issued", "tools_out", "returned"].includes(l.status));
    const managerOk = isManager(ctx) && !req.closed_at && !onPo && !issued;
    if (!ownEarly && !managerOk) {
      if (isManager(ctx)) fail("This request is closed, on a PO, or has something issued, so it cannot be deleted. Cancel it instead.");
      fail("You can delete your request only while it is a draft or waiting for approval. Cancel it instead.");
    }
    if (!req.is_draft && !reason) fail("A reason is required to delete a submitted request.");
    run("DELETE FROM mr_stock_ledger WHERE request_line_id IN (SELECT id FROM mr_request_lines WHERE request_id=?)", requestId);
    run("DELETE FROM mr_request_lines WHERE request_id=?", requestId);
    run("DELETE FROM mr_history WHERE entity='request' AND entity_id=?", requestId);
    run("DELETE FROM mr_email_actions WHERE kind='request' AND entity_id=?", requestId);
    run("DELETE FROM mr_requests WHERE id=?", requestId);
    log(ctx, "request_deleted", null, ref, "Request deleted", { note: `${ref} · items: ${lines.map((l) => `${l.description} ${qtyFmt(l.qty)} ${l.unit}`).join("; ") || "none"}${reason ? ` · reason: ${reason}` : ""}` });
    return { notice: `${ref} deleted.` };
  });
}

// =====================================================================================
// Stock check (mr_stock_check)
// =====================================================================================
export function stockCheck(ctx: Ctx, lineId: number, input: { item_id?: unknown; new_item_name?: unknown; new_item_reorder?: unknown; result: unknown }): Result {
  const out = tx(() => {
    const l = getLine(lineId, ctx.cid) || fail("Line not found.");
    if (!keepsSite(ctx.who, l.site_id)) fail("Only the store keeper of this site, or a manager, can check stock.");
    if (l.status !== "approved_stock_check") fail(`Line ${l.line_no} is not waiting for a stock check.`);
    let itemId: number | null = l.item_id;
    const newName = s(input.new_item_name);
    if (newName) {
      itemId = run("INSERT INTO mr_items (company_id, name, unit, reorder_level, created_at, is_tool) VALUES (?,?,?,?,?,?)", ctx.cid, newName, l.unit, Math.max(0, n(input.new_item_reorder) || 0), now(), l.is_tool).id;
      log(ctx, "stock", itemId, newName, "Stock item created", { note: `From ${l.req_number} line ${l.line_no}` });
    } else if (s(input.item_id)) {
      const item = one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=? AND hidden=0", n(input.item_id), ctx.cid) || fail("Choose a stock item of this company.");
      if (item.id !== l.item_id && !!item.is_tool !== !!l.is_tool) fail(`${item.name} is a ${item.is_tool ? "tool" : "material"}, but line ${l.line_no} asks for a ${l.is_tool ? "tool" : "material"}. Amend the line to the right item first.`);
      itemId = item.id;
    }
    if (itemId !== l.item_id) run("UPDATE mr_request_lines SET item_id=? WHERE id=?", itemId, lineId);
    const need = Number(l.approved_qty);
    const free = itemId ? freeStock(itemId, l.site_id, lineId) : 0;
    const result = s(input.result) || "auto";
    const stamp = [ctx.who.id, now()] as const;
    // In stock: ready to issue, no approval needed. Not (enough) in stock: waits for the one approval to buy.
    const toStock = (q: number) => run("UPDATE mr_request_lines SET status='in_stock', stock_qty=?, stock_checked_by=?, stock_checked_at=? WHERE id=?", q, ...stamp, lineId);
    const toApproval = () => run("UPDATE mr_request_lines SET status='pending_approval', stock_qty=NULL, stock_checked_by=?, stock_checked_at=? WHERE id=?", ...stamp, lineId);
    let msg: string;
    if (result === "in_stock") {
      if (!itemId) fail("Link the line to a stock item first.");
      if (free < need) fail(`Not enough free stock: the store has ${qtyFmt(free)} free, the line needs ${qtyFmt(need)}.`);
      toStock(need);
      msg = `In Stock – ready to issue (${qtyFmt(need)} ${l.unit})`;
    } else if (result === "buy" || !itemId || free <= 0) {
      toApproval();
      msg = "Not in stock – waiting for approval to buy";
    } else if (free >= need) {
      toStock(need);
      msg = `In Stock – ready to issue (${qtyFmt(need)} ${l.unit})`;
    } else {
      // Part in stock: the line keeps what the store has (ready to issue), a new line is added for the rest, which needs approval to buy.
      const rest = need - free;
      run("UPDATE mr_request_lines SET qty=?, approved_qty=?, status='in_stock', stock_qty=?, stock_checked_by=?, stock_checked_at=? WHERE id=?", free, free, free, ...stamp, lineId);
      const lineNo = Number(val("SELECT MAX(line_no) FROM mr_request_lines WHERE request_id=?", l.request_id)) + 1;
      run(
        `INSERT INTO mr_request_lines (request_id, line_no, description, unit, qty, est_price, location_of_use, purpose, has_expiry, shelf_life, storage_condition, expiry_risk,
          item_id, is_tool, status, approved_qty, stock_checked_by, stock_checked_at, parent_line_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'pending_approval', ?,?,?,?)`,
        l.request_id, lineNo, l.description, l.unit, rest, l.est_price, l.location_of_use, l.purpose, l.has_expiry, l.shelf_life, l.storage_condition, l.expiry_risk,
        itemId, l.is_tool, rest, ...stamp, lineId,
      );
      msg = `Split: ${qtyFmt(free)} ${l.unit} in stock, ${qtyFmt(rest)} ${l.unit} to buy (new line ${lineNo}, waiting for approval)`;
    }
    log(ctx, "request", l.request_id, l.req_number, `Line ${l.line_no} stock checked`, { note: `${l.description}: ${msg}` });
    const after = getLines(l.request_id);
    return {
      requestId: l.request_id as number, msg,
      // The approver is emailed once, when the whole request is checked, not once per line.
      checkDone: !after.some((x) => x.status === "approved_stock_check"),
      needApproval: after.some((x) => x.status === "pending_approval"),
    };
  });
  let notice = "";
  if (out.checkDone) notice = out.needApproval
    ? `Stock check done: the items not in stock went to the approver. ${notifyRequestForApproval(ctx.cid, out.requestId, false, ctx.who)}`
    : "Stock check done: everything is in stock and ready to issue (no approval needed).";
  return { id: out.requestId, notice: `${out.msg}. ${notice}`.trim() };
}

// =====================================================================================
// Purchase orders (mr_po_create, edit, mr_po_decide, transitions, payment)
// =====================================================================================
export type PoHeaderIn = {
  site_id: unknown; supplier_id: unknown; payment_terms?: unknown; delivery_date?: unknown; contact_person?: unknown;
  quotation_ref?: unknown; quotation_date?: unknown; notes?: unknown; vat_rate?: unknown;
};
/** A PO line either comes from an "Approved – to buy" request line (request_line_id), or is a direct purchase with no request
 *  (description + unit, or a stock item). Direct purchases go into the site's store when received. */
export type PoLineIn = { request_line_id?: unknown; description?: unknown; unit?: unknown; item_id?: unknown; has_expiry?: unknown; qty: unknown; unit_price: unknown };
type CleanPoLine =
  | { kind: "request"; line: any; description: string; unit: string; qty: number; unit_price: number }
  | { kind: "direct"; line: null; item_id: number | null; has_expiry: number; description: string; unit: string; qty: number; unit_price: number };

function cleanPo(ctx: Ctx, h: PoHeaderIn, linesIn: PoLineIn[], allowedOnPo: number[] = []) {
  const site = siteOf(ctx, n(h.site_id));
  const sup = one<any>("SELECT * FROM co_suppliers WHERE id=? AND company_id=?", n(h.supplier_id), ctx.cid) || fail("Choose a supplier.");
  const vat = s(h.vat_rate) === "" ? Number(setting(ctx.cid, "vat_rate", "5")) : n(h.vat_rate);
  if (!(vat >= 0 && vat <= 100)) fail("VAT rate must be between 0 and 100.");
  const lines = linesIn.filter((l) => (s(l.request_line_id) || s(l.description) || s(l.item_id)) && (s(l.qty) || s(l.unit_price) || !s(l.request_line_id)));
  if (!lines.length) fail("Add at least one line: an “Approved – to buy” line, or an item bought directly.");
  const seen = new Set<number>();
  let directNo = 0;
  const clean: CleanPoLine[] = lines.map((li) => {
    const qty = n(li.qty);
    const price = n(li.unit_price);
    if (!s(li.request_line_id)) {
      // direct purchase, no request
      directNo++;
      let description = s(li.description);
      let unit = s(li.unit);
      let itemId: number | null = null;
      if (s(li.item_id)) {
        const item = one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=?", n(li.item_id), ctx.cid) || fail("A stock item is not of this company.");
        itemId = item.id; description = description || item.name; unit = item.unit;
      }
      const ref = `Direct line ${directNo}${description ? ` (${description})` : ""}`;
      if (!description) fail(`${ref}: describe the item.`);
      if (!UNITS.includes(unit)) fail(`${ref}: choose a unit.`);
      if (!(qty > 0)) fail(`${ref}: PO quantity must be above 0.`);
      if (!(price > 0)) fail(`${ref}: a unit price in AED is required.`);
      return { kind: "direct", line: null, item_id: itemId, has_expiry: li.has_expiry && s(li.has_expiry) !== "0" && s(li.has_expiry) !== "false" ? 1 : 0, description, unit, qty, unit_price: price };
    }
    const l = getLine(n(li.request_line_id), ctx.cid) || fail("A line is not on a request of this company.");
    if (seen.has(l.id)) fail("A line was picked twice.");
    seen.add(l.id);
    const ref = `${l.req_number} line ${l.line_no}`;
    if (l.status !== "to_buy" && !allowedOnPo.includes(l.id)) fail(`${ref}: only “Approved – to buy” lines can go on a PO.`);
    if (l.site_id !== site.id) fail(`${ref}: one PO delivers to one site; this line is for another site.`);
    if (!(qty > 0)) fail(`${ref}: PO quantity must be above 0.`);
    if (qty > Number(l.approved_qty)) fail(`${ref}: PO quantity cannot be more than the approved ${qtyFmt(l.approved_qty)}.`);
    if (!(price > 0)) fail(`${ref}: a unit price in AED is required.`);
    return { kind: "request", line: l, description: l.description, unit: l.unit, qty, unit_price: price };
  });
  return {
    site_id: site.id as number, supplier_id: sup.id as number, payment_terms: s(h.payment_terms), delivery_date: s(h.delivery_date), contact_person: s(h.contact_person),
    quotation_ref: s(h.quotation_ref), quotation_date: s(h.quotation_date), notes: s(h.notes), vat_rate: vat, lines: clean,
  };
}

function insertPoLines(ctx: Ctx, poId: number, number: string, lines: CleanPoLine[], logRequests: boolean) {
  for (const l of lines) {
    if (l.kind === "request") {
      run("INSERT INTO mr_po_lines (po_id, request_line_id, item_id, description, unit, qty, unit_price) VALUES (?,?,?,?,?,?,?)", poId, l.line.id, l.line.item_id || null, l.description, l.unit, l.qty, l.unit_price);
      run("UPDATE mr_request_lines SET status='po_raised' WHERE id=?", l.line.id);
      if (logRequests) log(ctx, "request", l.line.request_id, l.line.req_number, `Line ${l.line.line_no} on PO`, { note: `${number}: ${qtyFmt(l.qty)} ${l.unit} @ AED ${l.unit_price}` });
    } else {
      run("INSERT INTO mr_po_lines (po_id, request_line_id, item_id, has_expiry, description, unit, qty, unit_price) VALUES (?,NULL,?,?,?,?,?,?)", poId, l.item_id, l.has_expiry, l.description, l.unit, l.qty, l.unit_price);
    }
  }
}

/**
 * One approval in the whole flow. Lines from a request were already approved to buy (after the stock check), so an LPO
 * made only of them needs no second approval: it goes to the supplier. A line bought directly (no request) has had no
 * approval at all, so an LPO with one goes to the purchase approver once.
 */
const needsPoApproval = (lines: { kind: string }[]) => lines.some((l) => l.kind === "direct");
const directCount = (poId: number) => Number(val("SELECT COUNT(*) FROM mr_po_lines WHERE po_id=? AND request_line_id IS NULL", poId));

/**
 * An approved LPO goes out: emailed to the supplier (LPO PDF attached, replies to whoever did the step), then marked Sent,
 * and Accounts get their copy. Without a supplier email, or with email off, it stays "Ready – email to supplier".
 */
function sendOut(ctx: Ctx, poId: number): string {
  const po = getPo(poId, ctx.cid);
  const email = s(po.supplier_email);
  if (!email) return `${po.supplier_name} has no email address: add it on the supplier page and press “Email LPO to supplier”, or send the LPO yourself and press “Mark sent to supplier”.`;
  const r = notifyPoToSupplier(ctx.cid, poId, ctx.who);
  if (!r.delivered) return `${r.notice} The LPO is ready to send: press “Mark sent to supplier” once it has gone.`;
  run("UPDATE mr_pos SET status='sent', sent_at=? WHERE id=? AND status='approved'", now(), poId);
  log(ctx, "po", poId, po.number, "LPO emailed to supplier", { note: email });
  return `${r.notice} ${notifyPoToAccounts(ctx.cid, poId, ctx.who)}`;
}

/** After saving (not as a draft): either the one approval (direct purchases), or straight out to the supplier. */
function releasePo(ctx: Ctx, poId: number, kind: "raised" | "edited"): string {
  if (directCount(poId) > 0) return `Waiting for purchase approval (it has items bought directly, with no approved request). ${notifyPoForApproval(ctx.cid, poId, kind, ctx.who)}`;
  return sendOut(ctx, poId);
}

export function createPo(ctx: Ctx, header: PoHeaderIn, linesIn: PoLineIn[], asDraft = false): Result {
  if (!poCanEdit(ctx.who)) fail("Only a manager, a request approver or a purchase approver can raise a PO.");
  const id = tx(() => {
    const p = cleanPo(ctx, header, linesIn);
    const number = nextNumber(`LPO-${year()}`);
    const status = asDraft ? "draft" : needsPoApproval(p.lines) ? "pending_approval" : "approved";
    const poId = run(
      `INSERT INTO mr_pos (company_id, number, site_id, supplier_id, status, payment_terms, delivery_date, contact_person, quotation_ref, quotation_date, notes, vat_rate, created_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ctx.cid, number, p.site_id, p.supplier_id, status, p.payment_terms, p.delivery_date, p.contact_person, p.quotation_ref, p.quotation_date, p.notes, p.vat_rate, ctx.who.id, now(),
    ).id;
    insertPoLines(ctx, poId, number, p.lines, true);
    const direct = p.lines.filter((l) => l.kind === "direct").length;
    const next = asDraft ? "not sent yet" : status === "pending_approval" ? "waiting for purchase approval" : "lines already approved to buy, going to the supplier";
    log(ctx, "po", poId, number, asDraft ? "PO saved as draft" : "PO raised", { note: `${p.lines.length} line(s)${direct ? `, ${direct} bought directly (no request)` : ""}, ${next}` });
    return poId;
  });
  const number = getPo(id, ctx.cid).number;
  if (asDraft) return { id, notice: `PO ${number} saved as a draft. Nobody is emailed until you submit it.` };
  return { id, notice: `PO ${number} raised. ${releasePo(ctx, id, "raised")}` };
}

export const PO_EDITABLE = ["draft", "pending_approval", "rejected", "approved"];

/** Editing a PO is allowed until it is sent. Saving releases it again (approval only for direct purchases); lines taken off go back to "to buy". */
export function updatePo(ctx: Ctx, poId: number, header: PoHeaderIn, linesIn: PoLineIn[], asDraft = false): Result {
  if (!poCanEdit(ctx.who)) fail("You cannot edit POs.");
  let wasDraft = false;
  tx(() => {
    const po = getPo(poId, ctx.cid) || fail("PO not found.");
    if (!PO_EDITABLE.includes(po.status)) fail("A PO can be edited only until it is sent to the supplier.");
    wasDraft = po.status === "draft";
    if (asDraft && !wasDraft) fail("Only a draft PO can be saved as a draft. This one was already submitted.");
    const old = getPoLines(poId);
    const p = cleanPo(ctx, header, linesIn, old.map((l: any) => l.request_line_id).filter(Boolean));
    if (p.site_id !== po.site_id) fail("A PO's site cannot be changed. Cancel it and raise a new one.");
    const keep = new Set(p.lines.flatMap((l) => (l.kind === "request" ? [l.line.id] : [])));
    for (const o of old) {
      if (o.request_line_id && !keep.has(o.request_line_id)) {
        run("UPDATE mr_request_lines SET status='to_buy' WHERE id=?", o.request_line_id);
        log(ctx, "po", poId, po.number, "Line taken off", { note: `${o.description} — back to “to buy”` });
      }
    }
    run("DELETE FROM mr_po_lines WHERE po_id=?", poId);
    insertPoLines(ctx, poId, po.number, p.lines, false);
    const fields = ["supplier_id", "payment_terms", "delivery_date", "contact_person", "quotation_ref", "quotation_date", "notes", "vat_rate"] as const;
    for (const f of fields) if (String(po[f] ?? "") !== String((p as any)[f] ?? "")) log(ctx, "po", poId, po.number, "PO edited", { field: f, old: po[f], new: (p as any)[f] });
    const status = asDraft ? "draft" : needsPoApproval(p.lines) ? "pending_approval" : "approved";
    run(
      `UPDATE mr_pos SET supplier_id=?, payment_terms=?, delivery_date=?, contact_person=?, quotation_ref=?, quotation_date=?, notes=?, vat_rate=?,
       status=?, decided_by=NULL, decided_at=NULL, reject_reason=NULL WHERE id=?`,
      p.supplier_id, p.payment_terms, p.delivery_date, p.contact_person, p.quotation_ref, p.quotation_date, p.notes, p.vat_rate, status, poId,
    );
    const what = status === "pending_approval" ? "sent for purchase approval" : "going to the supplier";
    log(ctx, "po", poId, po.number, asDraft ? "Draft saved" : wasDraft ? `Draft submitted — ${what}` : `PO edited — ${what}`, { note: `${p.lines.length} line(s)` });
  });
  if (asDraft) return { id: poId, notice: "Draft saved. Nobody is emailed until you submit it." };
  return { id: poId, notice: `${wasDraft ? "PO submitted." : "PO updated."} ${releasePo(ctx, poId, wasDraft ? "raised" : "edited")}` };
}

/** A draft PO is released as it is: to the supplier, or (with direct purchases) to the purchase approver. */
export function submitPoDraft(ctx: Ctx, poId: number): Result {
  if (!poCanEdit(ctx.who)) fail("You cannot submit POs.");
  const po = getPo(poId, ctx.cid) || fail("PO not found.");
  if (po.status !== "draft") fail("Only a draft PO can be submitted.");
  if (!getPoLines(poId).length) fail("Add at least one line before submitting.");
  tx(() => {
    const status = directCount(poId) > 0 ? "pending_approval" : "approved";
    run("UPDATE mr_pos SET status=? WHERE id=?", status, poId);
    log(ctx, "po", poId, po.number, status === "pending_approval" ? "Draft submitted for purchase approval" : "Draft submitted — going to the supplier");
  });
  return { id: poId, notice: `${po.number} submitted. ${releasePo(ctx, poId, "raised")}` };
}

/** “Email LPO to supplier”: the first time for a ready LPO (e.g. after adding the supplier's email), or again for a sent one. */
export function emailPoToSupplier(ctx: Ctx, poId: number): Result {
  if (!poCanEdit(ctx.who)) fail("You cannot send POs.");
  const po = getPo(poId, ctx.cid) || fail("PO not found.");
  if (po.status === "approved") return { id: poId, notice: sendOut(ctx, poId) };
  if (!["sent", "confirmed", "partially_delivered"].includes(po.status)) fail("Only an approved or sent LPO can be emailed to the supplier.");
  if (!s(po.supplier_email)) fail(`${po.supplier_name} has no email address. Add it on the supplier page first.`);
  const r = notifyPoToSupplier(ctx.cid, poId, ctx.who, true);
  if (r.delivered) log(ctx, "po", poId, po.number, "LPO emailed to supplier again", { note: s(po.supplier_email) });
  return { id: poId, notice: r.notice };
}

export function decidePo(ctx: Ctx, poId: number, approveIt: boolean, reasonIn: unknown, via = "app"): Result {
  const reason = s(reasonIn);
  tx(() => {
    if (!canDecidePo(ctx.cid, ctx.who)) fail("Only a purchase approver decides purchases (or a request approver when the company has no purchase approver).");
    const po = getPo(poId, ctx.cid) || fail("PO not found.");
    if (po.status !== "pending_approval") fail("This PO is not waiting for purchase approval.");
    if (!approveIt && !reason) fail("A reason is required to reject a purchase.");
    run("UPDATE mr_pos SET status=?, decided_by=?, decided_at=?, reject_reason=? WHERE id=?", approveIt ? "approved" : "rejected", ctx.who.id, now(), approveIt ? null : reason, poId);
    replaceLinks("po", poId);
    log(ctx, "po", poId, po.number, approveIt ? "Purchase approved" : "Purchase rejected", { note: `${reason}${via !== "app" ? ` (by ${via})` : ""}`.trim() || undefined });
  });
  const notice = notifyPoDecided(ctx.cid, poId, ctx.who);
  // Approved: it goes to the supplier straight away (and Accounts get their copy).
  const out = approveIt ? sendOut(ctx, poId) : "";
  return { id: poId, notice: `${approveIt ? "Purchase approved." : "Purchase rejected."} ${out} ${notice}`.replace(/\s+/g, " ").trim() };
}

/** Email 6 again ("send again"): new personal links for the purchase approvers; older links stop working. */
export function resendPoEmail(ctx: Ctx, poId: number): Result {
  if (!poCanEdit(ctx.who) && !canDecidePo(ctx.cid, ctx.who)) fail("You cannot send PO emails.");
  const po = getPo(poId, ctx.cid) || fail("PO not found.");
  if (po.status !== "pending_approval") fail("Only a PO waiting for purchase approval can be sent again.");
  log(ctx, "po", poId, po.number, "Approval email sent again");
  return { id: poId, notice: notifyPoForApproval(ctx.cid, poId, "again", ctx.who) };
}

export function poTransition(ctx: Ctx, poId: number, to: "sent" | "confirmed" | "cancelled" | "closed", reasonIn?: unknown): Result {
  const r = poTransitionTx(ctx, poId, to, reasonIn);
  // Sent by hand (no supplier email, or sent outside the app): Accounts still get their copy of the LPO.
  if (to === "sent") r.notice = `${r.notice} ${notifyPoToAccounts(ctx.cid, poId, ctx.who)}`;
  return r;
}

function poTransitionTx(ctx: Ctx, poId: number, to: "sent" | "confirmed" | "cancelled" | "closed", reasonIn?: unknown): Result {
  const reason = s(reasonIn);
  return tx(() => {
    if (!poCanEdit(ctx.who)) fail("You cannot change POs.");
    const po = getPo(poId, ctx.cid) || fail("PO not found.");
    const lines = getPoLines(poId);
    const received = lines.reduce((a: number, l: any) => a + Number(l.received_qty), 0);
    if (to === "sent") {
      if (po.status !== "approved") fail("“Sent” is refused until the purchase is approved.");
      run("UPDATE mr_pos SET status='sent', sent_at=? WHERE id=?", now(), poId);
    } else if (to === "confirmed") {
      if (po.status !== "sent") fail("Only a PO sent to the supplier can be confirmed.");
      run("UPDATE mr_pos SET status='confirmed', confirmed_at=? WHERE id=?", now(), poId);
    } else if (to === "cancelled") {
      if (received > 0) fail("Cancel is refused once any goods arrived.");
      if (!["draft", "pending_approval", "rejected", "approved", "sent", "confirmed"].includes(po.status)) fail("This PO can no longer be cancelled.");
      for (const l of lines) if (l.request_line_id && l.line_status === "po_raised") run("UPDATE mr_request_lines SET status='to_buy' WHERE id=?", l.request_line_id);
      run("UPDATE mr_pos SET status='cancelled', cancelled_at=? WHERE id=?", now(), poId);
      replaceLinks("po", poId);
    } else if (to === "closed") {
      if (!["partially_delivered", "fully_delivered"].includes(po.status)) fail("Only a partly or fully delivered PO can be closed.");
      // Closing a partly delivered PO marks received lines Delivered and the rest Cancelled.
      for (const l of lines) {
        if (!l.request_line_id) continue; // direct purchase: nothing on a request to update
        if (Number(l.received_qty) > 0) {
          if (l.line_status === "partially_delivered") run("UPDATE mr_request_lines SET status='delivered' WHERE id=?", l.request_line_id);
        } else if (["po_raised", "partially_delivered"].includes(l.line_status)) {
          run("UPDATE mr_request_lines SET status='cancelled' WHERE id=?", l.request_line_id);
        }
      }
      run("UPDATE mr_pos SET status='closed', closed_at=? WHERE id=?", now(), poId);
    }
    const label = { sent: "Sent to supplier", confirmed: "Confirmed by supplier", cancelled: "PO cancelled", closed: "PO closed" }[to];
    log(ctx, "po", poId, po.number, label, { note: reason || undefined });
    return { id: poId, notice: `${po.number}: ${label}.` };
  });
}

/** Proforma invoice from the supplier against an LPO: saved on the PO and emailed to Accounts (with the file), for payment. */
export type ProformaIn = { file: string; original_name?: unknown; doc_ref?: unknown; amount?: unknown; notes?: unknown };

export function uploadProforma(ctx: Ctx, poId: number, input: ProformaIn): Result {
  const out = tx(() => {
    if (!canUploadProforma(ctx.who)) fail("Only whoever raises LPOs, or Accounts, can upload a proforma invoice.");
    const po = getPo(poId, ctx.cid) || fail("PO not found.");
    if (!PO_OUT.includes(po.status)) fail("A proforma invoice can be uploaded once the LPO has been sent to the supplier.");
    if (!input.file) fail("Choose the proforma invoice file (PDF or photo).");
    const amountText = s(input.amount);
    const amount = amountText === "" ? null : n(amountText);
    if (amount !== null && !(amount > 0)) fail("Proforma amount must be above 0 (or leave it empty).");
    const ref = s(input.doc_ref);
    const docId = run(
      "INSERT INTO mr_po_docs (company_id, po_id, kind, file, original_name, doc_ref, amount, notes, uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      ctx.cid, poId, "proforma", input.file, s(input.original_name) || null, ref || null, amount, s(input.notes) || null, ctx.who.id, now(),
    ).id;
    run("UPDATE mr_pos SET proforma_at=? WHERE id=?", now(), poId);
    const again = Number(val("SELECT COUNT(*) FROM mr_po_docs WHERE po_id=? AND kind='proforma'", poId)) > 1;
    log(ctx, "po", poId, po.number, again ? "Revised proforma invoice uploaded" : "Proforma invoice uploaded",
      { note: [ref && `No. ${ref}`, amount !== null && `AED ${money(amount)}`, s(input.original_name)].filter(Boolean).join(" · ") || undefined });
    return { docId, number: po.number as string };
  });
  const notice = notifyProforma(ctx.cid, poId, out.docId, ctx.who);
  return { id: poId, notice: `Proforma invoice saved on ${out.number}. ${notice}` };
}

export function logPayment(ctx: Ctx, poId: number, refIn: unknown): Result {
  const ref = s(refIn);
  const r = tx(() => {
    if (!canLogPayment(ctx.who)) fail("Only Accounts (or an admin) logs payments.");
    const po = getPo(poId, ctx.cid) || fail("PO not found.");
    if (!PO_OUT.includes(po.status)) fail("A payment can be logged only after the PO was sent.");
    if (!ref) fail("Payment reference is required.");
    run("UPDATE mr_pos SET payment_ref=?, paid_at=?, paid_by=? WHERE id=?", ref, now(), ctx.who.id, poId);
    log(ctx, "po", poId, po.number, po.payment_ref ? "Payment updated" : "Payment logged", { field: "payment_ref", old: po.payment_ref, new: ref });
    return { first: !po.payment_ref };
  });
  // First payment: purchasing and the store are told the supplier can now deliver.
  const notice = r.first ? notifyPaid(ctx.cid, poId, ctx.who) : "";
  return { id: poId, notice: `Payment logged. ${notice}`.trim() };
}

// =====================================================================================
// Receiving (mr_receive), issuing (mr_issue), tool returns, closing
// =====================================================================================
export type ReceiveLineIn = { po_line_id: unknown; qty: unknown; rejected?: unknown; reject_reason?: unknown; batch_date?: unknown; expiry_date?: unknown };

export function receive(ctx: Ctx, poId: number, head: { location: unknown; dn_ref?: unknown; photo?: string | null; gps?: GpsIn }, linesIn: ReceiveLineIn[]): Result {
  return stockTx(ctx, () => {
    const po = getPo(poId, ctx.cid) || fail("PO not found.");
    if (!keepsSite(ctx.who, po.site_id)) fail("Only the store keeper of the PO's site, or a manager, can receive.");
    if (!["approved", "sent", "confirmed", "partially_delivered"].includes(po.status)) fail("Goods can be received only on a PO that is approved, sent, confirmed or partly delivered.");
    const location = s(head.location);
    if (!location) fail("Say the exact unit, area or location where the goods were placed.");
    const gps = checkGps(one<any>("SELECT * FROM mr_sites WHERE id=?", po.site_id), head.gps || {}, fail);
    const poLines = new Map(getPoLines(poId).map((l: any) => [l.id, l]));
    const work = linesIn
      .map((li) => ({ li, qty: s(li.qty) === "" ? 0 : n(li.qty), rej: s(li.rejected) === "" ? 0 : n(li.rejected) }))
      .filter((w) => w.qty > 0 || w.rej > 0 || Number.isNaN(w.qty) || Number.isNaN(w.rej));
    if (!work.length) fail("Enter a quantity received (or rejected) for at least one line.");
    if (new Set(work.map((w) => Number(w.li.po_line_id))).size !== work.length) fail("The same PO line is listed twice in this delivery. Enter it once.");
    const number = nextNumber(`GRN-${year()}`);
    const grnId = run(
      `INSERT INTO mr_grns (company_id, number, po_id, site_id, location, dn_ref, photo, received_by, created_at,
         gps_lat, gps_lng, gps_accuracy, gps_at, gps_distance_m, gps_check, gps_reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ctx.cid, number, poId, po.site_id, location, s(head.dn_ref), head.photo || null, ctx.who.id, now(),
      gps.lat, gps.lng, gps.accuracy, gps.at, gps.distance, gps.check, gps.reason,
    ).id;
    if (gps.check === "away") log(ctx, "po", poId, po.number, "Received away from the site", { note: `${number}: ${gpsText({ gps_check: gps.check, gps_distance_m: gps.distance, gps_reason: gps.reason })}` });
    const notes: string[] = [];
    for (const { li, qty, rej } of work) {
      const pl = poLines.get(n(li.po_line_id)) || fail("A line is not on this PO.");
      if (!(qty >= 0) || !(rej >= 0)) fail(`${pl.description}: quantities cannot be negative.`);
      const remaining = Number(pl.qty) - Number(pl.received_qty);
      if (qty > remaining + 1e-9) fail(`${pl.description}: only ${qtyFmt(remaining)} ${pl.unit} is still to come.`);
      const reason = s(li.reject_reason);
      if (rej > 0 && !reason) fail(`${pl.description}: a rejected quantity needs a reason (e.g. wet bags).`);
      const batch = s(li.batch_date);
      const expiry = s(li.expiry_date);
      if (pl.has_expiry && qty > 0) {
        if (!batch && !expiry) fail(`${pl.description}: shelf-life item — enter a batch/manufacture date or an expiry date.`);
        if (expiry && expiry < today()) fail(`${pl.description}: expired goods (expiry ${expiry}) are refused.`);
      }
      run(
        "INSERT INTO mr_grn_lines (grn_id, po_line_id, qty_received, qty_rejected, reject_reason, batch_date, expiry_date) VALUES (?,?,?,?,?,?,?)",
        grnId, pl.id, qty, rej, reason || null, batch || null, expiry || null,
      );
      if (qty > 0 && !pl.request_line_id) {
        // direct purchase: straight into the site's store
        let itemId = pl.item_id || matchItem(ctx.cid, pl.description, pl.unit);
        if (!itemId) {
          itemId = run("INSERT INTO mr_items (company_id, name, unit, created_at) VALUES (?,?,?,?)", ctx.cid, pl.description, pl.unit, now()).id;
          log(ctx, "stock", itemId!, pl.description, "Stock item created", { note: `From ${po.number} (direct purchase)` });
        }
        ledger(ctx, itemId!, po.site_id, "in", qty, `${number} on ${po.number} (direct purchase)`, { type: "grn", id: grnId });
        run("UPDATE mr_po_lines SET received_qty=?, item_id=? WHERE id=?", Number(pl.received_qty) + qty, itemId, pl.id);
      } else if (qty > 0) {
        const line = getLine(pl.request_line_id, ctx.cid);
        const itemId = ensureItem(ctx, line);
        ledger(ctx, itemId, po.site_id, "in", qty, `${number} on ${po.number}`, { type: "grn", id: grnId, lineId: line.id });
        const newPoRec = Number(pl.received_qty) + qty;
        run("UPDATE mr_po_lines SET received_qty=? WHERE id=?", newPoRec, pl.id);
        const lineRec = Number(line.received_qty) + qty;
        const full = newPoRec >= Number(pl.qty) - 1e-9;
        run("UPDATE mr_request_lines SET received_qty=?, status=? WHERE id=?", lineRec, full ? "delivered" : "partially_delivered", line.id);
        log(ctx, "request", line.request_id, line.req_number, `Line ${line.line_no} ${full ? "delivered" : "partly delivered"}`, { note: `${number}: ${qtyFmt(qty)} ${pl.unit} received at ${location}` });
      }
      notes.push(`${pl.description}: ${qtyFmt(qty)} received${rej ? `, ${qtyFmt(rej)} rejected (${reason})` : ""}`);
    }
    const after = getPoLines(poId);
    const allIn = after.every((l: any) => Number(l.received_qty) >= Number(l.qty) - 1e-9);
    run("UPDATE mr_pos SET status=? WHERE id=?", allIn ? "fully_delivered" : "partially_delivered", poId);
    log(ctx, "po", poId, po.number, `Goods received (${number})`, { note: `${notes.join("; ")} · placed at ${location}${s(head.dn_ref) ? ` · DN ${s(head.dn_ref)}` : ""}` });
    if (allIn) return { id: grnId, notice: `${number} saved. PO is now Fully Delivered.` };
    // Part delivery: say what is still to come, here and by email, so the next truck is expected.
    const rest = after.filter((l: any) => Number(l.received_qty) < Number(l.qty) - 1e-9)
      .map((l: any) => `${qtyFmt(Number(l.qty) - Number(l.received_qty))} ${l.unit} ${l.description}`).join(", ");
    const arrived = new Map(work.filter((w) => w.qty > 0).map((w) => [n(w.li.po_line_id), w.qty] as [number, number]));
    const mail = notifyPartDelivery(ctx.cid, poId, number, arrived, ctx.who);
    log(ctx, "po", poId, po.number, "Part delivery: more to come", { note: `Still to come: ${rest}. ${mail}` });
    return { id: grnId, notice: `${number} saved. PART delivery: still to come ${rest}. ${mail}` };
  });
}

export type GinLineIn = { line_id: unknown; expected_return?: unknown; spec?: unknown; remarks?: unknown };
export type GinIn = {
  request_id: unknown; lines: GinLineIn[]; location: unknown; cost_code?: unknown; department?: unknown;
  received_by?: unknown; signature?: string | null; source_site_id?: unknown; transfer_note?: unknown; notes?: unknown; gps?: GpsIn;
};

/** Issue one or more lines of a request to site, as one Goods Issue Note (GIN). Stock leaves the site's store, or another store (transfer). */
export function issueGin(ctx: Ctx, input: GinIn): Result {
  return stockTx(ctx, () => {
    const req = getRequest(n(input.request_id), ctx.cid) || fail("Request not found.");
    if (!keepsSite(ctx.who, req.site_id)) fail("Only the store keeper of this site, or a manager, can issue.");
    if (req.closed_at) fail("This request is closed.");
    const location = s(input.location);
    if (!location) fail("Say the exact unit, area or location it goes to.");
    const picked = (input.lines || []).filter((li) => s(li.line_id));
    if (!picked.length) fail("Tick at least one line to issue.");
    const site = siteOf(ctx, req.site_id);
    const srcId = s(input.source_site_id) ? n(input.source_site_id) : req.site_id;
    const from = srcId === req.site_id ? site : siteOf(ctx, srcId);
    if (from.id !== site.id && !keepsSite(ctx.who, from.id)) fail(`Only the store keeper of ${from.store_name}, or a manager, can issue from it.`);
    const gps = checkGps(site, input.gps || {}, fail);
    const number = nextNumber(`GIN-${site.code}-${year()}`);
    const ginId = run(
      `INSERT INTO mr_gins (company_id, number, request_id, site_id, source_site_id, transfer_note, location, cost_code, department, issue_status,
         received_by_name, signature, notes, issued_by, created_at, gps_lat, gps_lng, gps_accuracy, gps_at, gps_distance_m, gps_check, gps_reason)
       VALUES (?,?,?,?,?,?,?,?,?,'full',?,?,?,?,?,?,?,?,?,?,?,?)`,
      ctx.cid, number, req.id, site.id, from.id === site.id ? null : from.id, from.id === site.id ? null : s(input.transfer_note) || null, location,
      s(input.cost_code) || req.project_ref || null, s(input.department) || null, s(input.received_by) || req.requester_name, input.signature || null, s(input.notes) || null,
      ctx.who.id, now(), gps.lat, gps.lng, gps.accuracy, gps.at, gps.distance, gps.check, gps.reason,
    ).id;
    const done: string[] = [];
    const seen = new Set<number>();
    for (const li of picked) {
      const l = getLine(n(li.line_id), ctx.cid) || fail("Line not found.");
      if (l.request_id !== req.id || seen.has(l.id)) fail("A line can be issued once, on its own request.");
      seen.add(l.id);
      if (!["in_stock", "delivered"].includes(l.status)) fail("Only lines that are In Stock or Delivered can be issued.");
      if (!l.item_id) fail("Link the line to a stock item first.");
      const qty = l.status === "in_stock" ? Number(l.stock_qty) : Number(l.received_qty);
      if (!(qty > 0)) fail("Nothing to issue on this line.");
      const bal = balance(l.item_id, from.id);
      if (bal < qty - 1e-9) fail(`${from.store_name} holds only ${qtyFmt(bal)} ${l.unit} of ${l.description}; line ${l.line_no} needs ${qtyFmt(qty)}.`);
      const isTool = !!l.is_tool;
      const due = s(li.expected_return);
      if (isTool) {
        if (!due) fail("A tool needs an expected return date.");
        if (due < today()) fail("The expected return date cannot be in the past.");
      }
      const fromNote = from.id === site.id ? "" : ` from ${from.store_name}`;
      ledger(ctx, l.item_id, from.id, "out", -qty, `Issued on ${l.req_number} (${number}) to ${location}${fromNote}`, { type: "request", id: l.request_id, lineId: l.id });
      run(
        "UPDATE mr_request_lines SET status=?, issued_qty=?, issue_location=?, issued_at=?, issued_by=?, expected_return=? WHERE id=?",
        isTool ? "tools_out" : "issued", qty, location, now(), ctx.who.id, isTool ? due : null, l.id,
      );
      const approved = Number(l.approved_qty ?? l.qty);
      const remarks = [s(li.remarks), approved < Number(l.qty) ? `approved ${qtyFmt(approved)} of ${qtyFmt(l.qty)}` : ""].filter(Boolean).join("; ");
      run("INSERT INTO mr_gin_lines (gin_id, request_line_id, item_id, description, spec, unit, qty_requested, qty_issued, balance, expected_return, remarks) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        ginId, l.id, l.item_id, l.description, s(li.spec) || null, l.unit, Number(l.qty), qty, Math.max(0, approved - qty), isTool ? due : null, remarks || null);
      log(ctx, "request", l.request_id, l.req_number, `Line ${l.line_no} ${isTool ? "tool issued" : "issued"}`, { note: `${qtyFmt(qty)} ${l.unit} ${l.description} to ${location}${fromNote} on ${number}${isTool ? `, due back ${due}` : ""}` });
      done.push(`${qtyFmt(qty)} ${l.unit}${picked.length > 1 ? ` ${l.description}` : ""}`);
    }
    // Partial: other lines of the request are still waiting to be issued (balance open against the MRF).
    const open = getLines(req.id).filter((x) => !FINAL_LINE.includes(x.status) && x.status !== "tools_out" && !["rejected", "cancelled"].includes(x.status));
    run("UPDATE mr_gins SET issue_status=? WHERE id=?", open.length ? "partial" : "full", ginId);
    log(ctx, "request", req.id, req.number, "Goods Issue Note", { note: `${number}: ${picked.length} line(s) to ${location}${from.id === site.id ? "" : ` from ${from.store_name}`}${open.length ? `, ${open.length} line(s) still open` : ", full issue"}${gps.check === "away" ? ` · ${gpsText({ gps_check: gps.check, gps_distance_m: gps.distance, gps_reason: gps.reason })}` : ""}` });
    return { id: req.id, notice: `Issued ${done.join(", ")} to ${location}. ${number} created.`, ginId } as Result;
  });
}

/** One line on its own (kept for the email links and older callers): still makes a GIN. */
export function issueLine(ctx: Ctx, lineId: number, input: { location: unknown; expected_return?: unknown }): Result {
  const l = getLine(lineId, ctx.cid) || fail("Line not found.");
  if (!keepsSite(ctx.who, l.site_id)) fail("Only the store keeper of this site, or a manager, can issue.");
  return issueGin(ctx, { request_id: l.request_id, lines: [{ line_id: lineId, expected_return: input.expected_return }], location: input.location });
}

/** GIN sign-off in the app: verified by the coordinator (site supervisor), authorised by the store admin / manager. */
export function signGin(ctx: Ctx, ginId: number, step: "verify" | "authorise"): Result {
  const g = one<any>("SELECT g.*, r.number req_number FROM mr_gins g JOIN mr_requests r ON r.id=g.request_id WHERE g.id=? AND g.company_id=?", ginId, ctx.cid) || fail("GIN not found.");
  if (step === "verify") {
    if (!canManage(ctx.who)) fail("Only a coordinator (site supervisor) or the admin verifies a GIN.");
    if (g.verified_at) fail("Already verified.");
    run("UPDATE mr_gins SET verified_by=?, verified_at=? WHERE id=?", ctx.who.id, now(), ginId);
  } else {
    if (!ctx.who.isAdmin) fail("Only the store admin / manager (Owner/Admin) authorises a GIN.");
    if (g.authorised_at) fail("Already authorised.");
    run("UPDATE mr_gins SET authorised_by=?, authorised_at=? WHERE id=?", ctx.who.id, now(), ginId);
  }
  log(ctx, "request", g.request_id, g.req_number, step === "verify" ? "GIN verified" : "GIN authorised", { note: g.number });
  return { id: g.request_id, notice: `${g.number} ${step === "verify" ? "verified" : "authorised"}.` };
}

export function returnTool(ctx: Ctx, lineId: number, input: { condition: unknown; restock?: unknown }): Result {
  return stockTx(ctx, () => {
    const l = getLine(lineId, ctx.cid) || fail("Line not found.");
    if (!keepsSite(ctx.who, l.site_id)) fail("Only the store keeper of this site, or a manager, can log a return.");
    if (l.status !== "tools_out") fail("This tool is not out.");
    const condition = s(input.condition);
    if (!condition) fail("Log the condition the tool came back in.");
    const restock = !["0", "false", "no"].includes(s(input.restock));
    const late = today() > s(l.expected_return) ? 1 : 0;
    if (restock) ledger(ctx, l.item_id, l.site_id, "return", Number(l.issued_qty), `Tool returned on ${l.req_number} (${condition})`, { type: "request", id: l.request_id, lineId });
    run("UPDATE mr_request_lines SET status='returned', returned_at=?, return_condition=?, return_late=? WHERE id=?", now(), condition, late, lineId);
    log(ctx, "request", l.request_id, l.req_number, `Line ${l.line_no} tool returned${late ? " LATE" : ""}`, { note: `Condition: ${condition}${restock ? "" : " · not put back into stock"}${late ? ` · was due ${l.expected_return}` : ""}` });
    return { id: l.request_id, notice: `Tool returned${late ? " (late)" : ""}.` };
  });
}

/**
 * Close a request. Issuing to site is optional: lines still in the store (In Stock, or Delivered and not issued) become
 * "Kept in store", and their goods stay in the store's stock, free for other requests. Tools out must come back first,
 * and anything still waiting for the stock check, approval, an LPO or a delivery keeps the request open.
 */
export function closeRequest(ctx: Ctx, requestId: number): Result {
  return tx(() => {
    const req = getRequest(requestId, ctx.cid) || fail("Request not found.");
    if (!keepsSite(ctx.who, req.site_id)) fail("Only the store keeper or a manager can close a request.");
    if (req.is_draft) fail("A draft cannot be closed.");
    if (req.closed_at) fail("Already closed.");
    if (req.cancelled_at) fail("A cancelled request cannot be closed.");
    const lines = getLines(requestId);
    if (!lines.length || lines.every((l) => ["rejected", "cancelled"].includes(l.status))) fail("Every line was rejected or cancelled, so there is nothing to close.");
    const open = lines.filter((l) => !FINAL_LINE.includes(l.status) && !CLOSE_IN_STORE.includes(l.status));
    if (open.length) fail(`Line ${open.map((l) => l.line_no).join(", ")} is still on its way (tools out, or waiting for stock check, approval, LPO or delivery). Lines in the store can stay there; the rest must finish first.`);
    const noLoc = lines.filter((l) => ["issued", "returned"].includes(l.status) && !s(l.issue_location));
    if (noLoc.length) fail("Every issued line must have its exact location.");
    const kept = lines.filter((l) => CLOSE_IN_STORE.includes(l.status));
    for (const l of kept) {
      run("UPDATE mr_request_lines SET status='kept_in_store' WHERE id=?", l.id);
      log(ctx, "request", requestId, req.number, `Line ${l.line_no} kept in store`, { note: `${l.description}: not issued to site; stays in ${req.store_name}` });
    }
    run("UPDATE mr_requests SET closed_at=?, closed_by=? WHERE id=?", now(), ctx.who.id, requestId);
    log(ctx, "request", requestId, req.number, "Closed", { note: kept.length ? `${kept.length} line(s) not issued, kept in store` : undefined });
    return { id: requestId, notice: `${req.number} closed.${kept.length ? ` ${kept.length} line(s) not issued stay in ${req.store_name}.` : ""}` };
  });
}

// =====================================================================================
// Stock page: items, opening stock, adjustments
// =====================================================================================
const canStoreWork = (ctx: Ctx) => isManager(ctx) || isStoreKeeper(ctx.who);

export function createItem(ctx: Ctx, input: { name: unknown; unit: unknown; category?: unknown; reorder_level?: unknown; is_tool?: unknown }): Result {
  if (!canStoreWork(ctx)) fail("Only a store keeper or a manager can add stock items.");
  const name = s(input.name);
  const unit = s(input.unit);
  if (!name) fail("Item name is required.");
  if (!UNITS.includes(unit)) fail("Choose a unit.");
  if (matchItem(ctx.cid, name, unit)) fail("An item with that name and unit already exists.");
  const reorder = Math.max(0, n(input.reorder_level) || 0);
  const tool = ["1", "true", "tool"].includes(s(input.is_tool)) ? 1 : 0;
  const id = run("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?,?,?,?,?,?,?)", ctx.cid, name, unit, s(input.category), reorder, now(), tool).id;
  log(ctx, "stock", id, name, "Stock item created", tool ? { note: "Tool/equipment" } : {});
  return { id, notice: `${tool ? "Tool" : "Item"} “${name}” added.` };
}

/** Moves an item between Materials and Tools & equipment on the Stock page. */
export function setItemTool(ctx: Ctx, itemId: number, tool: boolean): Result {
  if (!canStoreWork(ctx)) fail("Only a store keeper or a manager can change stock items.");
  const item = one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=?", itemId, ctx.cid) || fail("Item not found.");
  if (!!item.is_tool === tool) return { id: itemId, notice: "No change." };
  run("UPDATE mr_items SET is_tool=? WHERE id=?", tool ? 1 : 0, itemId);
  log(ctx, "stock", itemId, item.name, tool ? "Moved to Tools & equipment" : "Moved to Materials", { field: "type", old: tool ? "Material" : "Tool/equipment", new: tool ? "Tool/equipment" : "Material" });
  return { id: itemId, notice: `“${item.name}” moved to ${tool ? "Tools & equipment" : "Materials"}.` };
}

export function updateItem(ctx: Ctx, itemId: number, input: { name?: unknown; category?: unknown; reorder_level?: unknown }): Result {
  if (!canStoreWork(ctx)) fail("Only a store keeper or a manager can edit stock items.");
  const item = one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=?", itemId, ctx.cid) || fail("Item not found.");
  const name = s(input.name) || item.name;
  const reorder = s(input.reorder_level) === "" ? item.reorder_level : n(input.reorder_level);
  if (!(reorder >= 0)) fail("Reorder level cannot be negative.");
  return stockTx(ctx, () => {
  touched.set(itemId, `Reorder level set to ${qtyFmt(reorder)}`);
  run("UPDATE mr_items SET name=?, category=?, reorder_level=? WHERE id=?", name, s(input.category ?? item.category), reorder, itemId);
  if (Number(reorder) !== Number(item.reorder_level)) log(ctx, "stock", itemId, name, "Reorder level changed", { field: "reorder_level", old: item.reorder_level, new: reorder });
  return { id: itemId, notice: "Item saved." };
  });
}

export function stockMove(ctx: Ctx, input: { item_id: unknown; site_id: unknown; kind: unknown; qty: unknown; reason: unknown }): Result {
  return stockTx(ctx, () => {
    const item = one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=?", n(input.item_id), ctx.cid) || fail("Item not found.");
    const site = siteOf(ctx, n(input.site_id));
    if (!keepsSite(ctx.who, site.id)) fail("Only that store's keeper or a manager can change its stock.");
    const mode = s(input.kind);
    const kind = mode === "opening" ? "opening" : "adjust";
    let qty = n(input.qty);
    let reason = s(input.reason);
    if (!reason) fail("A reason is required (count, damage, found…).");
    const bal = balance(item.id, site.id);
    if (mode === "count") {
      // The store keeper types what is physically there; the ledger records the difference, so history stays complete.
      if (Number.isNaN(qty) || String(input.qty ?? "").trim() === "") fail("Enter the quantity you counted (0 or more).");
      if (qty < 0) fail("A counted quantity cannot be below 0.");
      const target = qty;
      qty = Math.round((target - bal) * 1e6) / 1e6;
      if (Math.abs(qty) < 1e-9) fail(`${site.store_name} already holds ${qtyFmt(bal)} ${item.unit} of ${item.name}. Nothing to change.`);
      reason = `Counted ${qtyFmt(target)} (was ${qtyFmt(bal)}) — ${reason}`;
    } else {
      if (!qty || Number.isNaN(qty)) fail("Enter a quantity (not 0).");
      if (kind === "opening" && qty < 0) fail("Opening stock must be above 0.");
    }
    if (bal + qty < -1e-9) fail(`This would take ${site.store_name} below 0 (it holds ${qtyFmt(bal)} ${item.unit}).`);
    ledger(ctx, item.id, site.id, kind, qty, reason, { type: "stock", id: item.id });
    log(ctx, "stock", item.id, item.name, mode === "count" ? "Stock count set" : kind === "opening" ? "Opening stock" : "Stock adjusted", { note: `${site.store_name}: ${qty > 0 ? "+" : ""}${qtyFmt(qty)} ${item.unit} — ${reason}` });
    return { id: item.id, notice: `${site.store_name}: ${item.name} ${qty > 0 ? "+" : ""}${qtyFmt(qty)} ${item.unit}.` };
  });
}

export function deleteItem(ctx: Ctx, itemId: number): Result {
  return tx(() => {
    if (!isManager(ctx)) fail("Deleting an item needs a manager.");
    const item = one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=?", itemId, ctx.cid) || fail("Item not found.");
    const inStock = Number(val("SELECT COUNT(*) FROM (SELECT site_id, SUM(qty) q FROM mr_stock_ledger WHERE item_id=? GROUP BY site_id HAVING q > 0)", itemId)) > 0;
    if (inStock) fail("This item is still in stock somewhere. Adjust it to 0 first.");
    const onOpen = Number(val(
      `SELECT COUNT(*) FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
       WHERE l.item_id=? AND r.closed_at IS NULL AND l.status NOT IN ('issued','returned','rejected','cancelled')`, itemId)) > 0;
    if (onOpen) fail("This item is on an open request or an open PO.");
    const historyRows = Number(val("SELECT COUNT(*) FROM mr_stock_ledger WHERE item_id=?", itemId)) + Number(val("SELECT COUNT(*) FROM mr_request_lines WHERE item_id=?", itemId));
    if (historyRows > 0) {
      run("UPDATE mr_items SET hidden=1 WHERE id=?", itemId);
      log(ctx, "stock", itemId, item.name, "Stock item hidden", { note: "It has history, so it is hidden instead of deleted" });
      return { notice: `“${item.name}” has history, so it was hidden instead of deleted.` };
    }
    run("DELETE FROM mr_items WHERE id=?", itemId);
    log(ctx, "stock", itemId, item.name, "Stock item deleted");
    return { notice: `“${item.name}” deleted.` };
  });
}

// =====================================================================================
// Suppliers
// =====================================================================================
export function supplierOptions(cid: number) {
  const mine = all<any>("SELECT id, name, phone, email, contact_person FROM co_suppliers WHERE company_id=? AND active=1 ORDER BY name", cid);
  const seen = new Set(mine.map((x) => x.name.trim().toLowerCase()));
  const others = all<any>(
    `SELECT s.id, s.name, s.phone, s.email, s.contact_person, c.name company FROM co_suppliers s JOIN companies c ON c.id=s.company_id
     WHERE s.company_id<>? AND s.active=1 AND c.active=1 AND c.is_construction=1 ORDER BY c.id, s.name`, cid,
  );
  const groups: Record<string, any[]> = {};
  for (const o of others) {
    const k = o.name.trim().toLowerCase();
    if (seen.has(k)) continue; // names that repeat are shown once
    seen.add(k);
    (groups[o.company] ||= []).push(o);
  }
  return { mine, groups };
}

/** Picking another company's supplier copies it into the current company (or uses the one with that name there). */
export function supplierIntoCompany(ctx: Ctx, supplierId: number): number {
  const sup = one<any>("SELECT * FROM co_suppliers WHERE id=?", supplierId) || fail("Supplier not found.");
  if (sup.company_id === ctx.cid) return sup.id;
  const existing = val<number>("SELECT id FROM co_suppliers WHERE company_id=? AND lower(trim(name))=lower(trim(?))", ctx.cid, sup.name);
  if (existing) return existing;
  const id = run(
    "INSERT INTO co_suppliers (company_id, name, phone, email, address, trn, contact_person, created_at) VALUES (?,?,?,?,?,?,?,?)",
    ctx.cid, sup.name, sup.phone, sup.email, sup.address, sup.trn, sup.contact_person, now(),
  ).id;
  log(ctx, "settings", null, sup.name, "Supplier copied from another company");
  return id;
}

export function createSupplier(ctx: Ctx, input: { name: unknown; phone?: unknown; email?: unknown; address?: unknown; trn?: unknown; contact_person?: unknown }): number {
  if (!poCanEdit(ctx.who)) fail("You cannot add suppliers.");
  const name = s(input.name);
  if (!name) fail("Supplier name is required.");
  const existing = val<number>("SELECT id FROM co_suppliers WHERE company_id=? AND lower(trim(name))=lower(trim(?))", ctx.cid, name);
  if (existing) return existing;
  return run(
    "INSERT INTO co_suppliers (company_id, name, phone, email, address, trn, contact_person, created_at) VALUES (?,?,?,?,?,?,?,?)",
    ctx.cid, name, s(input.phone), s(input.email), s(input.address), s(input.trn), s(input.contact_person), now(),
  ).id;
}

const SUPPLIER_FIELDS = { name: "Name", contact_person: "Contact person", phone: "Phone", email: "Email", address: "Address", trn: "TRN", trade_licence: "Trade licence no.", categories: "Items / categories supplied" } as const;
type SupplierIn = Partial<Record<keyof typeof SUPPLIER_FIELDS, unknown>>;

/** Save a supplier's master record (add when id is null). Every change is kept in the supplier's history. */
export function saveSupplier(ctx: Ctx, id: number | null, input: SupplierIn): Result {
  if (!poCanEdit(ctx.who) && !canSettings(ctx.who)) fail("You cannot change suppliers.");
  return tx(() => {
    const v = Object.fromEntries(Object.keys(SUPPLIER_FIELDS).map((k) => [k, s((input as any)[k])])) as Record<keyof typeof SUPPLIER_FIELDS, string>;
    if (!v.name) fail("Supplier name is required.");
    if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) fail("That email address does not look right.");
    const clash = val<number>("SELECT id FROM co_suppliers WHERE company_id=? AND lower(trim(name))=lower(trim(?)) AND id<>?", ctx.cid, v.name, id ?? 0);
    if (clash) fail(`A supplier called “${v.name}” already exists.`);
    if (id === null) {
      const newId = run(
        "INSERT INTO co_suppliers (company_id, name, contact_person, phone, email, address, trn, trade_licence, categories, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
        ctx.cid, v.name, v.contact_person, v.phone, v.email, v.address, v.trn, v.trade_licence, v.categories, now(),
      ).id;
      log(ctx, "supplier", newId, v.name, "Supplier added");
      return { id: newId, notice: `${v.name} added.` };
    }
    const old = one<any>("SELECT * FROM co_suppliers WHERE id=? AND company_id=?", id, ctx.cid) || fail("Supplier not found.");
    let changed = 0;
    for (const k of Object.keys(SUPPLIER_FIELDS) as (keyof typeof SUPPLIER_FIELDS)[]) {
      if (String(old[k] ?? "") !== v[k]) { changed++; log(ctx, "supplier", id, v.name, `${SUPPLIER_FIELDS[k]} changed`, { field: k, old: old[k] ?? "", new: v[k] }); }
    }
    if (!changed) return { id, notice: "Nothing changed." };
    run("UPDATE co_suppliers SET name=?, contact_person=?, phone=?, email=?, address=?, trn=?, trade_licence=?, categories=? WHERE id=?",
      v.name, v.contact_person, v.phone, v.email, v.address, v.trn, v.trade_licence, v.categories, id);
    return { id, notice: "Supplier saved." };
  });
}

export function setSupplierActive(ctx: Ctx, id: number, active: boolean): Result {
  if (!poCanEdit(ctx.who) && !canSettings(ctx.who)) fail("You cannot change suppliers.");
  const sup = one<any>("SELECT * FROM co_suppliers WHERE id=? AND company_id=?", id, ctx.cid) || fail("Supplier not found.");
  run("UPDATE co_suppliers SET active=? WHERE id=?", active ? 1 : 0, id);
  log(ctx, "supplier", id, sup.name, active ? "Supplier made active" : "Supplier made inactive");
  return { id, notice: active ? `${sup.name} is active again.` : `${sup.name} is inactive: it is no longer offered on new POs.` };
}

// =====================================================================================
// Settings
// =====================================================================================
function needSettings(ctx: Ctx) {
  if (!canSettings(ctx.who)) fail("Only Owner/Admin or people with Settings access can change settings.");
}

export function addRole(ctx: Ctx, userId: unknown, role: unknown, siteId?: unknown): Result {
  needSettings(ctx);
  const r = s(role);
  if (!ROLES[r]) fail("Unknown role.");
  const u = one<any>("SELECT * FROM users WHERE id=? AND active=1", n(userId)) || fail("Choose a person.");
  let site: number | null = null;
  if (r === "store_keeper" && s(siteId)) site = siteOf(ctx, n(siteId)).id;
  const dup = val("SELECT id FROM mr_roles WHERE company_id=? AND user_id=? AND role=? AND site_id IS ?", ctx.cid, u.id, r, site);
  if (dup) fail(`${u.name} already has that role.`);
  run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", ctx.cid, u.id, r, site, now());
  // Tick the pages this role works on (Owner/Admin can untick them on the Users page).
  const added = (ROLE_PAGES[r] ?? []).filter((p) => run("INSERT OR IGNORE INTO user_pages (user_id, page) VALUES (?,?)", u.id, p).changes);
  log(ctx, "settings", null, "Roles", "Role given", { note: `${u.name}: ${ROLES[r]}${site ? ` (${one<any>("SELECT store_name FROM mr_sites WHERE id=?", site)?.store_name})` : r === "store_keeper" ? " (all stores)" : ""}` });
  return { notice: `${u.name} is now ${ROLES[r]}.${added.length && !u.is_admin ? ` Pages ticked for them: ${added.map((p) => PAGES[p]).join(", ")}.` : ""}` };
}

/** Users page: the pages a (non-admin) user may open. "My Requests" is always there. */
export function setUserPages(ctx: Ctx, userId: number, pages: string[]): Result {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can change page access.");
  const u = one<any>("SELECT * FROM users WHERE id=? AND deleted_at IS NULL", userId) || fail("User not found.");
  if (u.is_admin) fail(`${u.name} is Owner/Admin and opens every page.`);
  const want = [...new Set(pages.filter((p) => PAGES[p]))];
  const had = all<any>("SELECT page FROM user_pages WHERE user_id=?", userId).map((p) => p.page as string);
  return tx(() => {
    run("DELETE FROM user_pages WHERE user_id=?", userId);
    for (const p of want) run("INSERT INTO user_pages (user_id, page) VALUES (?,?)", userId, p);
    const on = want.filter((p) => !had.includes(p)).map((p) => PAGES[p]);
    const off = had.filter((p) => !want.includes(p)).map((p) => PAGES[p] ?? p);
    if (on.length || off.length) log(ctx, "settings", null, "Users", "Page access changed", { note: `${u.name}: ${[on.length ? `+ ${on.join(", ")}` : "", off.length ? `− ${off.join(", ")}` : ""].filter(Boolean).join(" · ")}` });
    return { notice: on.length || off.length ? `Page access saved for ${u.name}.` : "No change." };
  });
}

export function removeRole(ctx: Ctx, roleId: number): Result {
  needSettings(ctx);
  const row = one<any>("SELECT r.*, u.name FROM mr_roles r JOIN users u ON u.id=r.user_id WHERE r.id=? AND r.company_id=?", roleId, ctx.cid) || fail("Role not found.");
  run("DELETE FROM mr_roles WHERE id=?", roleId);
  log(ctx, "settings", null, "Roles", "Role removed", { note: `${row.name}: ${ROLES[row.role]}` });
  return { notice: `Removed ${ROLES[row.role]} from ${row.name}.` };
}

export function saveSettings(ctx: Ctx, values: Record<string, unknown>): Result {
  needSettings(ctx);
  const allowed = ["stale_days", "vat_rate", "tool_approval_threshold", "allow_self_approve", "report_to", "new_request_cc", "accounts_emails", "signer_title", "default_contact", "lpo_letterhead", "lpo_signature", "lpo_stamp", "auto_enabled", ...AUTO_SETTINGS.map((a) => a.key)];
  tx(() => {
    for (const [k, v] of Object.entries(values)) {
      if (!allowed.includes(k)) continue;
      let value = s(v);
      if (k === "stale_days" && !(n(value) >= 1)) fail("Stale days must be 1 or more.");
      if (k === "vat_rate" && !(n(value) >= 0 && n(value) <= 100)) fail("VAT rate must be between 0 and 100.");
      if (k === "tool_approval_threshold") {
        if (value === "") value = "0";
        if (!(n(value) >= 0)) fail("The tool/equipment limit must be 0 (off) or an AED amount.");
      }
      if (k === "allow_self_approve" || k === "auto_enabled") value = value === "1" ? "1" : "0";
      if (k.startsWith("auto_") && k !== "auto_enabled") {
        const label = AUTO_SETTINGS.find((a) => a.key === k)!.label;
        if (!(value !== "" && Number.isInteger(n(value)) && n(value) >= 0)) fail(`${label}: enter a whole number, 0 or more.`);
        value = String(n(value));
      }
      if (k === "report_to" || k === "new_request_cc" || k === "accounts_emails") {
        const bad = value.split(",").map((x) => x.trim()).filter(Boolean).filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
        if (bad.length) fail(`Not an email address: ${bad.join(", ")}`);
      }
      const old = setting(ctx.cid, k);
      if (old === value) continue;
      run("INSERT INTO mr_settings (company_id, key, value) VALUES (?,?,?) ON CONFLICT(company_id, key) DO UPDATE SET value=excluded.value", ctx.cid, k, value);
      log(ctx, "settings", null, "Settings", "Setting changed", { field: k, old, new: value });
    }
  });
  return { notice: "Settings saved." };
}

export function saveSite(ctx: Ctx, id: number | null, input: { code: unknown; name: unknown; kind: unknown; store_name: unknown; project_ref?: unknown; active?: unknown; lat?: unknown; lng?: unknown; radius_m?: unknown }): Result {
  needSettings(ctx);
  const code = s(input.code).toUpperCase();
  const name = s(input.name);
  if (!/^[A-Z0-9]{2,6}$/.test(code)) fail("Code must be 2–6 letters or digits (used in the MRF number).");
  if (!name) fail("Name is required.");
  const kind = ["project", "building", "yard"].includes(s(input.kind)) ? s(input.kind) : "project";
  const store = s(input.store_name) || `${name} Store`;
  const active = s(input.active) === "0" ? 0 : 1;
  const dup = val("SELECT id FROM mr_sites WHERE company_id=? AND code=? AND id<>?", ctx.cid, code, id || 0);
  if (dup) fail(`Code ${code} is already used in this company.`);
  // Map pin: no longer shown in the app (location is typed text only). Not given = keep what the site has.
  const keepPin = id != null && input.lat === undefined && input.lng === undefined && input.radius_m === undefined;
  const oldPin = keepPin ? siteOf(ctx, id!) : null;
  let latS = s(input.lat), lngS = s(input.lng);
  if (latS.includes(",") && !lngS) [latS, lngS] = latS.split(",").map((x) => x.trim());
  let lat: number | null = null, lng: number | null = null;
  if (oldPin) { lat = oldPin.lat ?? null; lng = oldPin.lng ?? null; }
  else if (latS || lngS) {
    lat = Number(latS); lng = Number(lngS);
    if (!validLatLng(lat, lng)) fail("Map location: give latitude and longitude, e.g. 25.0612 and 55.2081 (or paste “25.0612, 55.2081” from Google Maps).");
  }
  const radius = oldPin ? Number(oldPin.radius_m ?? 300) : s(input.radius_m) === "" ? 300 : Math.round(n(input.radius_m));
  if (!(radius >= 30 && radius <= 5000)) fail("Allowed distance must be between 30 and 5000 metres.");
  if (id) {
    const old = siteOf(ctx, id);
    run("UPDATE mr_sites SET code=?, name=?, kind=?, store_name=?, project_ref=?, active=?, lat=?, lng=?, radius_m=? WHERE id=?", code, name, kind, store, s(input.project_ref), active, lat, lng, radius, id);
    if (old.lat !== lat || old.lng !== lng || Number(old.radius_m) !== radius)
      log(ctx, "settings", id, name, "Site map location changed", { old: old.lat != null ? `${old.lat}, ${old.lng} (${old.radius_m} m)` : "none", new: lat != null ? `${lat}, ${lng} (${radius} m)` : "none" });
    return { id, notice: `${name} saved.` };
  }
  const newId = run("INSERT INTO mr_sites (company_id, code, name, kind, store_name, project_ref, active, lat, lng, radius_m) VALUES (?,?,?,?,?,?,?,?,?,?)", ctx.cid, code, name, kind, store, s(input.project_ref), active, lat, lng, radius).id;
  return { id: newId, notice: `${name} added.` };
}

export function addZone(ctx: Ctx, siteId: unknown, name: unknown): Result {
  needSettings(ctx);
  const site = siteOf(ctx, n(siteId));
  if (!s(name)) fail("Zone name is required.");
  run("INSERT INTO mr_zones (site_id, name) VALUES (?,?)", site.id, s(name));
  return { notice: "Zone added." };
}
export function removeZone(ctx: Ctx, zoneId: number): Result {
  needSettings(ctx);
  const z = one<any>("SELECT z.id FROM mr_zones z JOIN mr_sites s ON s.id=z.site_id WHERE z.id=? AND s.company_id=?", zoneId, ctx.cid) || fail("Zone not found.");
  run("DELETE FROM mr_zones WHERE id=?", z.id);
  return { notice: "Zone removed." };
}

// ---------- users (admin) ----------
/** Position / job title (e.g. Site Engineer): filled in automatically as "Requester's role" on that person's requests. */
export function setUserTitle(ctx: Ctx, userId: number, titleIn: unknown): Result {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can change a user's position.");
  const title = s(titleIn).slice(0, 80);
  const u = one<any>("SELECT * FROM users WHERE id=? AND deleted_at IS NULL", userId) || fail("User not found.");
  if ((u.job_title ?? "") === title) return { notice: "No change." };
  run("UPDATE users SET job_title=? WHERE id=?", title || null, userId);
  log(ctx, "settings", null, "Users", "Position changed", { note: `${u.name}: ${u.job_title || "none"} → ${title || "none"}` });
  return { notice: `Position saved for ${u.name}.` };
}

export function createUser(ctx: Ctx, input: { name: unknown; email: unknown; password: unknown; is_admin?: unknown; pages?: string[]; job_title?: unknown }): Result {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can add users.");
  const name = s(input.name);
  const email = s(input.email).toLowerCase();
  const pw = s(input.password);
  if (!name) fail("Name is required.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("A valid email is required.");
  if (pw.length < 6) fail("Password must be at least 6 characters.");
  if (val("SELECT id FROM users WHERE email=?", email)) fail("A user with that email already exists.");
  const id = run("INSERT INTO users (name, email, password_hash, is_admin, created_at, job_title) VALUES (?,?,?,?,?,?)", name, email, hashPassword(pw), s(input.is_admin) === "1" ? 1 : 0, now(), s(input.job_title).slice(0, 80) || null).id;
  const pages = s(input.is_admin) === "1" ? [] : (input.pages ?? []).filter((p) => PAGES[p]);
  for (const p of new Set(pages)) run("INSERT OR IGNORE INTO user_pages (user_id, page) VALUES (?,?)", id, p);
  log(ctx, "settings", null, "Users", "User added", { note: `${name} <${email}>${pages.length ? ` · pages: ${pages.map((p) => PAGES[p]).join(", ")}` : ""}` });
  return { id, notice: `${name} added.` };
}
export function setPassword(ctx: Ctx, userId: number, pw: unknown): Result {
  if (!ctx.who.isAdmin && ctx.who.id !== userId) fail("Only Owner/Admin can reset other people's passwords.");
  if (s(pw).length < 6) fail("Password must be at least 6 characters.");
  if (!run("UPDATE users SET password_hash=? WHERE id=? AND deleted_at IS NULL", hashPassword(s(pw)), userId).changes) fail("User not found.");
  return { notice: "Password changed." };
}
export function setUserActive(ctx: Ctx, userId: number, active: boolean): Result {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can do this.");
  if (userId === ctx.who.id) fail("You cannot deactivate yourself.");
  if (!run("UPDATE users SET active=? WHERE id=? AND deleted_at IS NULL", active ? 1 : 0, userId).changes) fail("User not found.");
  if (!active) run("DELETE FROM sessions WHERE user_id=?", userId);
  return { notice: active ? "User activated." : "User deactivated." };
}

/** Every column that puts a person's name on saved work. */
const USER_RECORDS: [table: string, columns: string[]][] = [
  ["mr_requests", ["requested_by", "closed_by"]],
  ["mr_request_lines", ["approved_by", "stock_checked_by", "issued_by"]],
  ["mr_pos", ["created_by", "decided_by", "paid_by"]],
  ["mr_grns", ["received_by"]],
  ["mr_gins", ["issued_by", "verified_by", "authorised_by"]],
  ["mr_stock_ledger", ["user_id"]],
  ["mr_history", ["user_id"]],
];
/** What deleting this person touches: shown in the confirm box before it happens. */
export function userFootprint(userId: number) {
  const hasRecords = USER_RECORDS.some(([t, cols]) => val(`SELECT 1 FROM ${t} WHERE ${cols.map((c) => `${c}=?`).join(" OR ")} LIMIT 1`, ...cols.map(() => userId)));
  const open = Number(val("SELECT COUNT(*) FROM mr_requests WHERE requested_by=? AND closed_at IS NULL AND cancelled_at IS NULL", userId));
  /** Roles nobody else active holds in that company: that work stops until someone else gets the role. */
  const onlyOne = all<any>(
    `SELECT DISTINCT r.role, c.name company FROM mr_roles r JOIN companies c ON c.id=r.company_id WHERE r.user_id=?
     AND NOT EXISTS (SELECT 1 FROM mr_roles o JOIN users u ON u.id=o.user_id WHERE o.company_id=r.company_id AND o.role=r.role AND o.user_id<>r.user_id AND u.active=1)`, userId,
  ).map((r) => `${ROLES[r.role] ?? r.role} (${r.company})`);
  return { hasRecords, open, onlyOne };
}
/**
 * Delete a user for good. Sign-in, email, password, roles, page access and email links go.
 * Someone with saved work keeps only their name, so old MRFs, LPOs, GRNs, GINs and the history still say who did what;
 * anyone else is removed completely. Either way the email address can be used for a new user.
 */
export function deleteUser(ctx: Ctx, userId: number): Result {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can delete users.");
  if (userId === ctx.who.id) fail("You cannot delete yourself.");
  return tx(() => {
    const u = one<any>("SELECT * FROM users WHERE id=? AND deleted_at IS NULL", userId) || fail("User not found.");
    const { hasRecords } = userFootprint(userId);
    for (const t of ["sessions", "user_pages", "mr_roles", "mr_email_actions"]) run(`DELETE FROM ${t} WHERE user_id=?`, userId);
    if (hasRecords) {
      // ".invalid" can never receive mail; an unusable hash can never match a password
      run("UPDATE users SET active=0, is_admin=0, email=?, password_hash=?, deleted_at=? WHERE id=?", `deleted-${userId}@deleted.invalid`, hashPassword(crypto.randomUUID()), now(), userId);
    } else {
      run("UPDATE app_email_settings SET updated_by=NULL WHERE updated_by=?", userId);
      run("DELETE FROM users WHERE id=?", userId);
    }
    log(ctx, "settings", null, "Users", "User deleted", { note: hasRecords ? `${u.name} (name kept on old records)` : u.name });
    const listed = Number(val("SELECT COUNT(*) FROM mr_settings WHERE key IN ('report_to','new_request_cc') AND instr(lower(value), lower(?)) > 0", u.email)) > 0;
    return { notice: `${u.name} is deleted for good.${hasRecords ? " Their name stays on old records." : ""}${listed ? ` ${u.email} is still typed in Settings as an address that gets emails; remove it there too.` : ""}` };
  });
}

export { requestStatus };

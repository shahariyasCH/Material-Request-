// Every rule of the Procurement module lives here, so the pages cannot get around it.
// Functions take a Ctx (current company + person) and either succeed or throw MrError with a plain message.
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import { checkGps, gpsText, validLatLng, type GpsIn } from "./geo";
import { AUTO_SETTINGS } from "./automation";
import { all, one, run, tx, val, hashPassword } from "./db";
import {
  type Ctx, MrError, fail, canManage, keepsSite, poCanEdit, canApproveRequests, canDecidePo, canLogPayment, canSettings, isStoreKeeper,
  getRequest, getLines, getLine, getPo, getPoLines, requestStatus, requestRef, freeStock, balance, setting, toolLimit, COMMITTED_LINE, FINAL_LINE,
  CLOSE_IN_STORE, ISSUABLE_LINE, PO_OUT, canUploadProforma, canUploadTaxInvoice, positionOf, readyQty, userById, usersWithRole,
} from "./queries";
import { APP_URL, button, esc, layout, replaceLinks, sendToMany } from "./mail";
import { AGENT_SETTINGS, agentCtx, agentOn } from "./agents";
export { supplierLink } from "./agents";
import {
  notifyLowStock, notifyPaid, notifyPartDelivery, notifyPoDecided, notifyPoForApproval, notifyPoToAccounts, notifyPoToSupplier, notifyPoCc, notifyProforma,
  notifyRequestDecided, notifyRequestForApproval, notifyStockCheck, notifyTaxInvoice,
} from "./notify";
import { AGENT_NAME, PAGES, ROLE_PAGES, UNITS, agentAs, money, qtyFmt, ROLES } from "./shared";
import { daysFromToday, fmtDate, now, today, year } from "./time";
import { adviceFor, adviceLines, recommend } from "./price-advice";
import { type Floor, floorsOf } from "./floors";
import { floorIn, placeText } from "./floor-names";
import { SHOWN, altText, fromAlt, hasAlt, qtyBoth, ruleText, snap, unitText } from "./units";

export type Result = { id?: number; notice?: string; next?: string; /** Nothing is left to do on this record. */ done?: boolean };

// ---------- small helpers ----------
const s = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());
const n = (v: unknown) => {
  const x = Number(s(v));
  return Number.isFinite(x) ? x : NaN;
};
const isManager = (ctx: Ctx) => canManage(ctx.who);

export async function log(ctx: Ctx, entity: string, entityId: number | null, ref: string, action: string, extra: { note?: string; field?: string; old?: unknown; new?: unknown } = {}) {
  await run(
    "INSERT INTO mr_history (company_id, entity, entity_id, ref, action, field, old_value, new_value, note, user_id, agent, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    ctx.cid, entity, entityId, ref, action, extra.field ?? null,
    extra.old === undefined ? null : s(extra.old), extra.new === undefined ? null : s(extra.new), extra.note ?? null,
    ctx.who.agent ? null : ctx.who.id, ctx.who.agent ?? null, now(),
  );
}

/** Numbers are shared across companies, so a number never repeats anywhere, and never reused. */
export async function nextNumber(key: string): Promise<string> {
  await run("INSERT INTO mr_sequences (name, value) VALUES (?, 1) ON DUPLICATE KEY UPDATE value = value + 1", key);
  const v = Number(await val("SELECT value FROM mr_sequences WHERE name=?", key));
  return `${key}-${String(v).padStart(4, "0")}`;
}

async function siteOf(ctx: Ctx, siteId: number) {
  const site = await one<any>("SELECT * FROM mr_sites WHERE id=? AND company_id=?", siteId, ctx.cid);
  if (!site) fail("Choose a project, building or yard of this company.");
  return site;
}

/** A quantity as it was typed, in the unit the stock is kept in ("10 wheelbarrows" of an item kept in m³). */
function inStockUnit(item: any, q: number, unit: unknown): number {
  const u = s(unit);
  if (!u || u === item.unit) return q;
  if (!hasAlt(item) || u !== item.alt_unit) fail(`${item.name} is counted in ${item.unit}${hasAlt(item) ? ` or ${item.alt_unit}` : ""} now. Write the quantity again.`);
  return fromAlt(item, q);
}
/** An item of this name that is kept in another unit and given out in this one (1 m³ = 15 wheelbarrows). One kept in this very unit goes first, but only while it holds stock. */
async function bySiteUnit(cid: number, description: string, unit: string): Promise<any | null> {
  const item = await one<any>("SELECT * FROM mr_items WHERE company_id=? AND hidden=0 AND lower(trim(name))=lower(trim(?)) AND alt_unit=? ORDER BY id LIMIT 1", cid, description, unit);
  if (!hasAlt(item)) return null;
  const own = await matchItem(cid, description, unit);
  return own && Number(await val("SELECT SUM(qty) FROM mr_stock_ledger WHERE item_id=?", own) || 0) > 1e-6 ? null : item;
}
/** The place things went to: the floor chosen (an id, "other", or "" for not chosen), else the floor the text names. */
async function placeOf(siteId: number, floorIn_: unknown, area: string): Promise<{ floorId: number | null; location: string }> {
  const floors = await floorsOf(siteId);
  if (!floors.length) return { floorId: null, location: area };
  if (floorIn_ === undefined || floorIn_ === null) return { floorId: floorIn(area, floors)?.id ?? null, location: area }; // chat and older callers
  const f = s(floorIn_);
  if (!f) fail("Choose the floor. If it is not on a floor, choose Other place.");
  if (f === "other") return { floorId: null, location: area };
  const floor = floors.find((x) => x.id === Number(f)) || fail("Choose the floor again.");
  return { floorId: floor.id, location: placeText(floor, area, floors).slice(0, 300) };
}

/** When a line is saved, try to match it to an existing stock item by description and unit. */
async function matchItem(cid: number, description: string, unit: string, tool = 0): Promise<number | null> {
  return await val<number>("SELECT id FROM mr_items WHERE company_id=? AND hidden=0 AND lower(trim(name))=lower(trim(?)) AND unit=? ORDER BY is_tool=? DESC, id LIMIT 1", cid, description, unit, tool) ?? null;
}

/** Is this a tool? A name on the Stock list decides for itself (cement is never a loan); anything else is what the requester chose. */
async function toolKind(cid: number, description: string, chosen: number): Promise<number> {
  const kinds = await all<any>("SELECT DISTINCT is_tool FROM mr_items WHERE company_id=? AND hidden=0 AND lower(trim(name))=lower(trim(?))", cid, description);
  return kinds.length === 1 ? Number(kinds[0].is_tool) : chosen;
}
const typeOf = (kinds: number[]) => (kinds.every((k) => k) ? "tool" : kinds.some((k) => k) ? "mixed" : "material");

/** A line takes the kind of its stock item, so a tool cannot leave the store as a material (with no return). What a line gave out as a material before stays used up. */
async function lineKind(lineId: number, requestId: number, tool: boolean) {
  await run("UPDATE mr_request_lines SET is_tool=?, back_qty=? WHERE id=?", tool ? 1 : 0, tool ? Number(await val("SELECT issued_qty FROM mr_request_lines WHERE id=?", lineId) || 0) : 0, lineId);
  await run("UPDATE mr_requests SET type=? WHERE id=?", typeOf((await getLines(requestId)).map((x) => x.is_tool)), requestId);
}
async function ensureItem(ctx: Ctx, line: any): Promise<number> {
  let id: number | null = line.item_id || await matchItem(ctx.cid, line.description, line.unit, line.is_tool);
  if (!id) {
    const tool = line.is_tool ? 1 : 0;
    id = (await run("INSERT INTO mr_items (company_id, name, unit, created_at, is_tool) VALUES (?,?,?,?,?)", ctx.cid, line.description, line.unit, now(), tool)).id;
    await log(ctx, "stock", id, line.description, "Stock item created", { note: `From ${line.req_number || "request"} line${tool ? " · tool/equipment" : ""}` });
  }
  if (id !== line.item_id) await run("UPDATE mr_request_lines SET item_id=? WHERE id=?", id, line.id);
  const kind = !!await val("SELECT is_tool FROM mr_items WHERE id=?", id);
  if (kind !== !!line.is_tool) await lineKind(line.id, line.request_id, kind);
  return id;
}

// Items whose stock changed in the current step; checked for "running low" once the step is saved.
// One list per step (two people can save at the same moment), carried along that step's awaits.
const touchedStore = new AsyncLocalStorage<Map<number, string>>();

async function ledger(ctx: Ctx, itemId: number, siteId: number, movement: string, qty: number, reason: string, ref?: { type: string; id: number; lineId?: number }) {
  const touched = touchedStore.getStore();
  if (touched && !touched.has(itemId)) touched.set(itemId, reason);
  await run(
    "INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, ref_type, ref_id, request_line_id, user_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ctx.cid, itemId, siteId, movement, qty, reason, ref?.type ?? null, ref?.id ?? null, ref?.lineId ?? null, ctx.who.id, now(),
  );
}

/**
 * Runs a step that changes stock, then (after it is saved) emails the request approvers about any item that has
 * just reached its reorder level. Each item alerts once; the flag clears when stock goes back above the level.
 */
async function stockTx(ctx: Ctx, fn: () => Promise<Result>): Promise<Result> {
  const touched = new Map<number, string>();
  {
    const r = await touchedStore.run(touched, () => tx(fn));
    const notes: string[] = [];
    for (const [itemId, cause] of touched) {
      const item = await one<any>("SELECT * FROM mr_items WHERE id=?", itemId);
      if (!item) continue;
      const stores = (await all<any>(
        `SELECT s.store_name, SUM(l.qty) qty FROM mr_stock_ledger l JOIN mr_sites s ON s.id=l.site_id WHERE l.item_id=? GROUP BY l.site_id ORDER BY s.id`, itemId,
      )).map((x) => ({ store_name: x.store_name, qty: Number(x.qty) }));
      const total = stores.reduce((t, x) => t + x.qty, 0);
      const low = Number(item.reorder_level) > 0 && total <= Number(item.reorder_level) + 1e-9;
      if (low && !item.low_alert_at && !item.hidden) {
        await run("UPDATE mr_items SET low_alert_at=? WHERE id=?", now(), itemId);
        await log(ctx, "stock", itemId, item.name, "Running low", { note: `${qtyFmt(total)} ${item.unit} left, reorder level ${qtyFmt(item.reorder_level)}` });
        notes.push(`${item.name} is running low (${qtyFmt(total)} ${item.unit} left). ${await notifyLowStock(ctx.cid, item, stores.filter((x) => Math.abs(x.qty) > 1e-9), cause, ctx.who)}`);
      } else if (!low && item.low_alert_at) {
        await run("UPDATE mr_items SET low_alert_at=NULL WHERE id=?", itemId);
      }
    }
    return notes.length ? { ...r, notice: [r.notice, ...notes].filter(Boolean).join(" ") } : r;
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

async function cleanHeader(ctx: Ctx, h: HeaderIn) {
  const site = await siteOf(ctx, n(h.site_id));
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
async function lastPrice(cid: number, itemId: number | null, description: string, unit: string): Promise<number> {
  return Number(await val(
    `SELECT pl.unit_price FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id
     WHERE p.company_id=? AND p.status NOT IN ('draft','rejected','cancelled') AND pl.unit_price>0 AND pl.unit=? AND (pl.item_id=? OR lower(trim(pl.description))=lower(trim(?)))
     ORDER BY pl.id DESC LIMIT 1`, cid, unit, itemId ?? -1, description) ?? 0);
}

/** "Plaster · 30 wheelbarrows": the wheelbarrows written on a line follow its quantity. add: also when it had none. */
function inSiteUnit(purpose: string, item: any, qty: number, add = false): string {
  if (!hasAlt(item)) return purpose;
  const parts = purpose.split(" · "), units = [unitText(item.alt_unit, 1), unitText(item.alt_unit, 2)];
  const keep = parts.filter((t) => !(/^[\d.,]+ /.test(t) && units.includes(t.replace(/^[\d.,]+ /, ""))));
  return add || keep.length < parts.length ? [...keep, altText(item, qty)].filter(Boolean).join(" · ") : purpose;
}

async function insertLines(ctx: Ctx, requestId: number, lines: ReturnType<typeof cleanLine>[]) {
  for (const [i, line] of lines.entries()) {
    // Asked for in wheelbarrows, bought and kept in m³: the line is in m³, so the stock check and the LPO are right.
    const other = await bySiteUnit(ctx.cid, line.description, line.unit);
    const l = other ? { ...line, unit: other.unit, qty: fromAlt(other, line.qty), est_price: line.est_price * Number(other.alt_per), purpose: line.purpose } : line;
    const itemId = await matchItem(ctx.cid, l.description, l.unit, l.is_tool);
    if (other || itemId) l.purpose = inSiteUnit(l.purpose, other || await one<any>("SELECT * FROM mr_items WHERE id=?", itemId!), l.qty, !!other);
    const price = l.est_price > 0 ? l.est_price : await lastPrice(ctx.cid, itemId, l.description, l.unit);
    await run(
      `INSERT INTO mr_request_lines (request_id, line_no, description, unit, qty, est_price, location_of_use, purpose, has_expiry, shelf_life, storage_condition, expiry_risk, item_id, is_tool, status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'draft')`,
      requestId, i + 1, l.description, l.unit, l.qty, price, l.location_of_use, l.purpose, l.has_expiry, l.shelf_life, l.storage_condition, l.expiry_risk,
      itemId, l.is_tool,
    );
  }
}

/** Save a draft (new when id is null). Only the person who raised it, or a manager, can edit it. */
export async function saveDraft(ctx: Ctx, id: number | null, header: HeaderIn, linesIn: LineIn[]): Promise<Result> {
  const h = await cleanHeader(ctx, header);
  const lines: ReturnType<typeof cleanLine>[] = [];
  for (const l of linesIn.filter((l) => s(l.description) || s(l.qty) || s(l.est_price)).map(cleanLine)) {
    lines.push({ ...l, is_tool: await toolKind(ctx.cid, l.description, h.type === "mixed" ? l.is_tool : h.type === "tool" ? 1 : 0) });
  }
  if (lines.length) h.type = typeOf(lines.map((l) => l.is_tool)); // what is really on it
  return await tx(async () => {
    if (id) {
      const req = await getRequest(id, ctx.cid) || fail("Request not found.");
      if (!req.is_draft) fail("Only a draft can be edited this way. Use Amend on a line instead.");
      if (req.requested_by !== ctx.who.id && !isManager(ctx)) fail("Only the person who raised this draft, or a manager, can edit it.");
      h.requester_role = await positionOf(ctx.cid, req.requested_by); // from the requester's account, not typed
      await run(
        `UPDATE mr_requests SET site_id=?, type=?, required_by=?, delivery_location=?, notes=?, requester_role=?, vehicle_type=?, offloading_method=?,
         offloading_crew=?, access_checked=?, storage_location=? WHERE id=?`,
        h.site_id, h.type, h.required_by, h.delivery_location, h.notes, h.requester_role, h.vehicle_type, h.offloading_method, h.offloading_crew, h.access_checked, h.storage_location, id,
      );
      await run("DELETE FROM mr_request_lines WHERE request_id=?", id);
      await insertLines(ctx, id, lines);
      await log(ctx, "request", id, `Draft #${id}`, "Draft saved", { note: `${lines.length} line(s)` });
      return { id };
    }
    h.requester_role = await positionOf(ctx.cid, ctx.who.id); // from the account, not typed
    const newId = (await run(
      `INSERT INTO mr_requests (company_id, site_id, type, required_by, delivery_location, notes, requester_role, vehicle_type, offloading_method, offloading_crew,
       access_checked, storage_location, is_draft, requested_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
      ctx.cid, h.site_id, h.type, h.required_by, h.delivery_location, h.notes, h.requester_role, h.vehicle_type, h.offloading_method, h.offloading_crew,
      h.access_checked, h.storage_location, ctx.who.id, now(),
    )).id;
    await insertLines(ctx, newId, lines);
    await log(ctx, "request", newId, `Draft #${newId}`, "Draft created", { note: `${lines.length} line(s)` });
    return { id: newId };
  });
}

/** Submit: gives the request its number MRF-[SITE]-[YYYY]-[0001] and sends every line straight to the stock check (no approval yet). */
export async function submitRequest(ctx: Ctx, id: number): Promise<Result> {
  const r = await tx(async () => {
    const req = await getRequest(id, ctx.cid) || fail("Request not found.");
    if (!req.is_draft) fail("This request was already submitted.");
    if (req.requested_by !== ctx.who.id && !isManager(ctx)) fail("Only the person who raised this draft, or a manager, can submit it.");
    const lines = await getLines(id);
    if (!lines.length) fail("Add at least one line before submitting.");
    if (!req.required_by) fail("Required by (date and time) is required to submit.");
    const number = await nextNumber(`MRF-${req.site_code}-${year()}`);
    await run("UPDATE mr_requests SET number=?, is_draft=0, submitted_at=? WHERE id=?", number, now(), id);
    // approved_qty carries the quantity through the stock check; the approver can still lower it for what has to be bought.
    await run("UPDATE mr_request_lines SET status='approved_stock_check', approved_qty=qty WHERE request_id=?", id);
    await log(ctx, "request", id, number, "Submitted", { note: `${lines.length} line(s) sent to the store for a stock check` });
    return number;
  });
  const agent = await stockAgent(ctx.cid, id);
  const notice = await notifyStockCheck(ctx.cid, id, false, ctx.who, agent.checked > 0);
  return { id, notice: `Submitted as ${r}. ${agent.summary}${notice}` };
}

// =====================================================================================
// Approval (mr_approve)
// =====================================================================================
export type Decision = { line_id: number; action: "approve" | "reject" | "skip"; qty?: unknown; reason?: unknown };

export async function approve(ctx: Ctx, requestId: number, decisions: Decision[], via = "app"): Promise<Result> {
  const out = await tx(async () => {
    const req = await getRequest(requestId, ctx.cid) || fail("Request not found.");
    const limit = await toolLimit(ctx.cid, req, await getLines(requestId));
    if (limit.needs && !await canDecidePo(ctx.cid, ctx.who)) fail(`Tool/equipment worth AED ${money(limit.threshold)} or more needs the purchase approver's approval.`);
    if (!limit.needs && !canApproveRequests(ctx.who)) fail("Only someone with the Request approver role can approve. Being Owner or Admin is not enough on its own.");
    if (req.is_draft) fail("A draft cannot be approved.");
    if (req.requested_by === ctx.who.id && await setting(ctx.cid, "allow_self_approve") !== "1") fail("You cannot approve a request you raised.");
    const lines = new Map((await getLines(requestId)).map((l) => [l.id, l]));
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
        await run("UPDATE mr_request_lines SET status='to_buy', approved_qty=?, approved_by=?, approved_at=?, to_buy_at=?, to_buy_reminded_at=NULL, reject_reason=NULL WHERE id=?", q, ctx.who.id, now(), now(), l.id);
        const what = q < Number(l.qty) ? `Approved to buy ${qtyFmt(q)} of ${qtyFmt(l.qty)}` : `Approved to buy ${qtyFmt(q)}`;
        await log(ctx, "request", requestId, req.number, `Line ${l.line_no} ${what.toLowerCase()}`, { note: `${l.description}${via !== "app" ? ` (by ${via})` : ""}` });
        done.push(`Line ${l.line_no} (${l.description}): ${what} ${l.unit}`);
      } else if (d.action === "reject") {
        const reason = s(d.reason);
        await run("UPDATE mr_request_lines SET status='rejected', approved_by=?, approved_at=?, reject_reason=? WHERE id=?", ctx.who.id, now(), reason || null, l.id);
        await log(ctx, "request", requestId, req.number, `Line ${l.line_no} rejected`, { note: `${l.description}${reason ? ` — ${reason}` : ""}${via !== "app" ? ` (by ${via})` : ""}` });
        done.push(`Line ${l.line_no} (${l.description}): Rejected${reason ? ` — ${reason}` : ""}`);
      }
    }
    if (!done.length) fail("Choose approve or reject for at least one line.");
    if (!(await getLines(requestId)).some((l) => l.status === "pending_approval")) await replaceLinks("request", requestId);
    return done;
  });
  const agentNote = await lpoAgentAdvice(ctx.cid, requestId);
  const notice = await notifyRequestDecided(ctx.cid, requestId, out, ctx.who);
  const approved = (await getLines(requestId)).some((l) => l.status === "to_buy");
  const req = await getRequest(requestId, ctx.cid);
  // Approved lines are ready for an LPO: someone who can raise one goes straight to it.
  const next = approved && poCanEdit(ctx.who) ? `po:${req.site_id}` : "";
  return { id: requestId, notice: `${out.length} line(s) decided.${approved ? " Next: raise the LPO." : ""}${agentNote} ${notice}${await closingAgent(ctx.cid, requestId)}`, next };
}

/**
 * LPO agent: once lines are Ready to buy, it compares the prices on earlier LPOs and writes on the request which supplier
 * was cheapest for each item. The LPO form shows the same advice; the buyer still chooses.
 */
async function lpoAgentAdvice(cid: number, requestId: number): Promise<string> {
  try {
    const req = await getRequest(requestId, cid);
    const lines = (await getLines(requestId)).filter((l) => l.status === "to_buy");
    if (!req || !lines.length) return "";
    const keys = lines.map((l) => ({ key: String(l.id), item_id: l.item_id, description: l.description, unit: l.unit }));
    const advice = await adviceFor(cid, keys);
    const pick = recommend(keys.map((k) => advice[k.key]), lines.map((l) => Number(l.approved_qty ?? l.qty)));
    const note = adviceLines(keys, advice, money).join(" · ");
    await log(agentCtx(cid, "lpo"), "request", requestId, req.number, pick ? `Supplier advice: ${pick.supplier_name}` : "Supplier advice: no earlier prices", { note });
    return pick ? ` ${AGENT_NAME} suggests ${pick.supplier_name} (cheapest for ${pick.cheapest} of ${pick.of} item(s) on earlier LPOs).` : "";
  } catch (e) {
    console.error("[lpo agent]", e);
    return "";
  }
}

// =====================================================================================
// Amend, cancel, delete
// =====================================================================================
const AMENDABLE = ["approved_stock_check", "pending_approval", "to_buy", "in_stock"];

export async function amendLine(ctx: Ctx, lineId: number, changes: { description?: unknown; unit?: unknown; qty?: unknown; est_price?: unknown; location_of_use?: unknown; purpose?: unknown }, reasonIn: unknown): Promise<Result> {
  const reason = s(reasonIn);
  const res = await tx(async () => {
    const l = await getLine(lineId, ctx.cid) || fail("Line not found.");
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
    const other = next.unit !== l.unit || next.description !== l.description ? await bySiteUnit(ctx.cid, next.description, next.unit) : null;
    if (other) { next.qty = fromAlt(other, next.qty); next.unit = other.unit; }
    const kept = other || (l.item_id && next.qty !== Number(l.qty) ? await one<any>("SELECT * FROM mr_items WHERE id=? AND unit=?", l.item_id, next.unit) : null);
    if (kept) next.purpose = inSiteUnit(next.purpose, kept, next.qty, !!other);
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => String(next[k] ?? "") !== String(l[k] ?? ""));
    if (!changed.length) fail("Nothing was changed.");
    const backToApproval = changed.some((k) => ["description", "unit", "qty"].includes(k));
    for (const k of changed) await log(ctx, "request", l.request_id, l.req_number, `Line ${l.line_no} amended`, { field: k, old: l[k], new: next[k], note: reason });
    await run(
      "UPDATE mr_request_lines SET description=?, unit=?, qty=?, est_price=?, location_of_use=?, purpose=? WHERE id=?",
      next.description, next.unit, next.qty, next.est_price, next.location_of_use, next.purpose, lineId,
    );
    if (backToApproval) {
      // Back to the start of the flow: the store checks stock again, and only what is then missing needs approval to buy.
      const wanted = await toolKind(ctx.cid, next.description, l.is_tool);
      const match = await matchItem(ctx.cid, next.description, next.unit, wanted);
      const kind = match ? Number(await val("SELECT is_tool FROM mr_items WHERE id=?", match)) : wanted;
      await run(
        `UPDATE mr_request_lines SET status='approved_stock_check', approved_qty=?, approved_by=NULL, approved_at=NULL, stock_qty=NULL,
         stock_checked_by=NULL, stock_checked_at=NULL, to_buy_at=NULL, to_buy_reminded_at=NULL, item_id=?, is_tool=? WHERE id=?`,
        next.qty, match, kind, lineId,
      );
      if (kind !== l.is_tool) await run("UPDATE mr_requests SET type=? WHERE id=?", typeOf((await getLines(l.request_id)).map((x) => x.is_tool)), l.request_id);
      await log(ctx, "request", l.request_id, l.req_number, `Line ${l.line_no} sent back to the stock check`, { note: "Quantity, item or unit changed: stock check and approval cleared" });
    }
    return { requestId: l.request_id as number, backToApproval };
  });
  if (!res.backToApproval) return { id: res.requestId, notice: "Line amended; stock check and approval kept." };
  const agent = await stockAgent(ctx.cid, res.requestId);
  const notice = await notifyStockCheck(ctx.cid, res.requestId, true, ctx.who, agent.checked > 0);
  return { id: res.requestId, notice: agent.checked ? `Line amended. ${agent.summary}${notice}` : `Line sent back to the store for a new stock check. ${notice}` };
}

export async function cancelRequest(ctx: Ctx, requestId: number, reasonIn: unknown): Promise<Result> {
  const reason = s(reasonIn);
  return await tx(async () => {
    const req = await getRequest(requestId, ctx.cid) || fail("Request not found.");
    if (req.requested_by !== ctx.who.id && !isManager(ctx)) fail("Only the requester or a manager can cancel.");
    if (req.is_draft) fail("A draft is deleted, not cancelled.");
    if (req.closed_at || req.cancelled_at) fail("This request is already closed or cancelled.");
    if (!reason) fail("A reason is required to cancel.");
    const lines = await getLines(requestId);
    if (lines.length && lines.every((l) => l.status === "rejected")) fail("Every line was rejected, so the request is already finished.");
    if (lines.some((l) => COMMITTED_LINE.includes(l.status))) fail("Something on this request was already bought, delivered or issued, so it cannot be cancelled.");
    await run("UPDATE mr_request_lines SET status='cancelled' WHERE request_id=? AND status NOT IN ('rejected','cancelled')", requestId);
    await run("UPDATE mr_requests SET cancelled_at=?, cancel_reason=? WHERE id=?", now(), reason, requestId);
    await replaceLinks("request", requestId);
    await log(ctx, "request", requestId, req.number, "Cancelled", { note: reason });
    return { id: requestId, notice: `${req.number} cancelled.` };
  });
}

export async function deleteRequest(ctx: Ctx, requestId: number, reasonIn: unknown): Promise<Result> {
  const reason = s(reasonIn);
  return await tx(async () => {
    const req = await getRequest(requestId, ctx.cid) || fail("Request not found.");
    const lines = await getLines(requestId);
    const ref = requestRef(req);
    const waiting = lines.every((l) => ["draft", "approved_stock_check", "pending_approval", "rejected"].includes(l.status));
    const onPo = Number(await val(`SELECT COUNT(*) FROM mr_po_lines WHERE request_line_id IN (SELECT id FROM mr_request_lines WHERE request_id=?)`, requestId)) > 0;
    const ownEarly = req.requested_by === ctx.who.id && !onPo && (req.is_draft || (waiting && !req.cancelled_at));
    const issued = lines.some((l) => l.issued_qty || ["issued", "tools_out", "returned"].includes(l.status));
    const managerOk = isManager(ctx) && !req.closed_at && !onPo && !issued;
    if (!ownEarly && !managerOk) {
      if (isManager(ctx)) fail("This request is closed, on a PO, or has something issued, so it cannot be deleted. Cancel it instead.");
      if (onPo) fail("This request was on an LPO, so it cannot be deleted. Cancel it instead.");
      fail("You can delete your request only while it is a draft or waiting for approval. Cancel it instead.");
    }
    if (!req.is_draft && !reason) fail("A reason is required to delete a submitted request.");
    // Only this request's own movements: older rows of things given out without a request carry another kind of line id here.
    await run("DELETE FROM mr_stock_ledger WHERE ref_type IN ('request','grn') AND request_line_id IN (SELECT id FROM mr_request_lines WHERE request_id=?)", requestId);
    await run("DELETE FROM mr_request_lines WHERE request_id=?", requestId);
    await run("DELETE FROM mr_history WHERE entity='request' AND entity_id=?", requestId);
    await run("DELETE FROM mr_email_actions WHERE kind='request' AND entity_id=?", requestId);
    await run("DELETE FROM mr_requests WHERE id=?", requestId);
    await log(ctx, "request_deleted", null, ref, "Request deleted", { note: `${ref} · items: ${lines.map((l) => `${l.description} ${qtyFmt(l.qty)} ${l.unit}`).join("; ") || "none"}${reason ? ` · reason: ${reason}` : ""}` });
    return { notice: `${ref} deleted.` };
  });
}

// =====================================================================================
// Stock check (mr_stock_check)
// =====================================================================================
export async function stockCheck(ctx: Ctx, lineId: number, input: { item_id?: unknown; new_item_name?: unknown; new_item_reorder?: unknown; result: unknown }): Promise<Result> {
  const out = await tx(async () => {
    const l = await getLine(lineId, ctx.cid) || fail("Line not found.");
    if (!keepsSite(ctx.who, l.site_id)) fail("Only the store keeper of this site, or a manager, can check stock.");
    if (l.status !== "approved_stock_check") fail(`Line ${l.line_no} is not waiting for a stock check.`);
    let itemId: number | null = l.item_id;
    const newName = s(input.new_item_name);
    if (newName) {
      itemId = (await run("INSERT INTO mr_items (company_id, name, unit, reorder_level, created_at, is_tool) VALUES (?,?,?,?,?,?)", ctx.cid, newName, l.unit, Math.max(0, n(input.new_item_reorder) || 0), now(), l.is_tool)).id;
      await log(ctx, "stock", itemId, newName, "Stock item created", { note: `From ${l.req_number} line ${l.line_no}` });
    } else if (s(input.item_id)) {
      const item = await one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=? AND hidden=0", n(input.item_id), ctx.cid) || fail("Choose a stock item of this company.");
      if (item.id !== l.item_id && !!item.is_tool !== !!l.is_tool) fail(`${item.name} is a ${item.is_tool ? "tool" : "material"}, but line ${l.line_no} asks for a ${l.is_tool ? "tool" : "material"}. Amend the line to the right item first.`);
      if (hasAlt(item) && l.unit === item.alt_unit) fail(`${item.name} is counted in ${item.unit} (${ruleText(item)}). Amend line ${l.line_no} to ${item.unit} first.`);
      itemId = item.id;
    }
    if (itemId !== l.item_id) await run("UPDATE mr_request_lines SET item_id=? WHERE id=?", itemId, lineId);
    const kind = itemId ? Number(await val("SELECT is_tool FROM mr_items WHERE id=?", itemId)) : l.is_tool;
    if (kind !== l.is_tool) { await lineKind(lineId, l.request_id, !!kind); l.is_tool = kind; }
    let need = Number(l.approved_qty);
    const free = itemId ? await freeStock(itemId, l.site_id, lineId) : 0;
    // 10 wheelbarrows are 0.666667 m³: a store that is short by such a rounding has all of it.
    if (free > 0 && need > free && need - free <= SHOWN) { need = free; await run("UPDATE mr_request_lines SET qty=IF(qty=approved_qty, ?, qty), approved_qty=? WHERE id=?", need, need, lineId); }
    const result = s(input.result) || "auto";
    const stamp = [ctx.who.id, now()] as const;
    // In stock: ready to issue, no approval needed. Not (enough) in stock: waits for the one approval to buy.
    const toStock = async (q: number) => await run("UPDATE mr_request_lines SET status='in_stock', stock_qty=?, stock_checked_by=?, stock_checked_at=? WHERE id=?", q, ...stamp, lineId);
    const toApproval = async () => await run("UPDATE mr_request_lines SET status='pending_approval', stock_qty=NULL, stock_checked_by=?, stock_checked_at=? WHERE id=?", ...stamp, lineId);
    let msg: string;
    if (result === "in_stock") {
      if (!itemId) fail("Link the line to a stock item first.");
      if (free < need) fail(`Not enough free stock: the store has ${qtyFmt(free)} free, the line needs ${qtyFmt(need)}.`);
      await toStock(need);
      msg = `In Stock – ready to issue (${qtyFmt(need)} ${l.unit})`;
    } else if (result === "buy" || !itemId || free <= 0) {
      await toApproval();
      msg = "Not in stock – waiting for approval to buy";
    } else if (free >= need) {
      await toStock(need);
      msg = `In Stock – ready to issue (${qtyFmt(need)} ${l.unit})`;
    } else {
      // Part in stock: the line keeps what the store has (ready to issue), a new line is added for the rest, which needs approval to buy.
      const rest = need - free;
      await run("UPDATE mr_request_lines SET qty=?, approved_qty=?, status='in_stock', stock_qty=?, stock_checked_by=?, stock_checked_at=? WHERE id=?", free, free, free, ...stamp, lineId);
      const lineNo = Number(await val("SELECT MAX(line_no) FROM mr_request_lines WHERE request_id=?", l.request_id)) + 1;
      await run(
        `INSERT INTO mr_request_lines (request_id, line_no, description, unit, qty, est_price, location_of_use, purpose, has_expiry, shelf_life, storage_condition, expiry_risk,
          item_id, is_tool, status, approved_qty, stock_checked_by, stock_checked_at, parent_line_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'pending_approval', ?,?,?,?)`,
        l.request_id, lineNo, l.description, l.unit, rest, l.est_price, l.location_of_use, l.purpose, l.has_expiry, l.shelf_life, l.storage_condition, l.expiry_risk,
        itemId, l.is_tool, rest, ...stamp, lineId,
      );
      msg = `Split: ${qtyFmt(free)} ${l.unit} in stock, ${qtyFmt(rest)} ${l.unit} to buy (new line ${lineNo}, waiting for approval)`;
    }
    await log(ctx, "request", l.request_id, l.req_number, `Line ${l.line_no} stock checked`, { note: `${l.description}: ${msg}` });
    const after = await getLines(l.request_id);
    return {
      requestId: l.request_id as number, msg,
      // The approver is emailed once, when the whole request is checked, not once per line.
      checkDone: !after.some((x) => x.status === "approved_stock_check"),
      needApproval: after.some((x) => x.status === "pending_approval"),
    };
  });
  let notice = "";
  if (out.checkDone) notice = out.needApproval
    ? `Stock check done: the items not in stock went to the approver. ${await notifyRequestForApproval(ctx.cid, out.requestId, false, ctx.who)}`
    : "Stock check done: everything is in stock and ready to issue (no approval needed).";
  return { id: out.requestId, notice: `${out.msg}. ${notice}`.trim() };
}

// =====================================================================================
// Purchase orders (mr_po_create, edit, mr_po_decide, transitions, payment)
// =====================================================================================
export type PoHeaderIn = {
  site_id: unknown; supplier_id: unknown; payment_terms?: unknown; delivery_date?: unknown; contact_person?: unknown;
  quotation_ref?: unknown; quotation_date?: unknown; notes?: unknown; vat_rate?: unknown; cc_emails?: unknown;
};

export const PO_CC_MAX = 10;
/**
 * The LPO CC box: internal addresses that get a copy of the LPO when it goes to the supplier. Separated by commas,
 * semicolons or new lines; duplicates dropped; never the supplier's own address (the supplier already gets the LPO).
 */
export function cleanCc(value: unknown, supplierEmail?: string | null): string | null {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const raw of s(value).split(/[,;\s]+/)) {
    const e = raw.trim().replace(/^<|>$/g, "");
    if (!e || seen.has(e.toLowerCase())) continue;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) fail(`CC: not an email address: ${e}`);
    seen.add(e.toLowerCase());
    list.push(e);
  }
  const sup = s(supplierEmail).toLowerCase();
  if (sup && seen.has(sup)) fail(`CC: ${supplierEmail} is the supplier's email. The supplier already gets the LPO; CC is only for other people.`);
  if (list.length > PO_CC_MAX) fail(`CC: at most ${PO_CC_MAX} addresses.`);
  return list.length ? list.join(", ") : null;
}
/** A PO line either comes from an "Approved – to buy" request line (request_line_id), or is a direct purchase with no request
 *  (description + unit, or a stock item). Direct purchases go into the site's store when received. */
export type PoLineIn = { request_line_id?: unknown; description?: unknown; unit?: unknown; item_id?: unknown; has_expiry?: unknown; qty: unknown; unit_price: unknown };
type CleanPoLine =
  | { kind: "request"; line: any; description: string; unit: string; qty: number; unit_price: number }
  | { kind: "direct"; line: null; item_id: number | null; has_expiry: number; description: string; unit: string; qty: number; unit_price: number };

async function cleanPo(ctx: Ctx, h: PoHeaderIn, linesIn: PoLineIn[], allowedOnPo: number[] = []) {
  const site = await siteOf(ctx, n(h.site_id));
  const sup = await one<any>("SELECT * FROM co_suppliers WHERE id=? AND company_id=?", n(h.supplier_id), ctx.cid) || fail("Choose a supplier.");
  const vat = s(h.vat_rate) === "" ? Number(await setting(ctx.cid, "vat_rate", "5")) : n(h.vat_rate);
  if (!(vat >= 0 && vat <= 100)) fail("VAT rate must be between 0 and 100.");
  const lines = linesIn.filter((l) => (s(l.request_line_id) || s(l.description) || s(l.item_id)) && (s(l.qty) || s(l.unit_price) || !s(l.request_line_id)));
  if (!lines.length) fail("Add at least one line: an “Approved – to buy” line, or an item bought directly.");
  const seen = new Set<number>();
  let directNo = 0;
  const clean: CleanPoLine[] = [];
  const cleanOne = async (li: PoLineIn): Promise<CleanPoLine> => {
    let qty = n(li.qty);
    const price = n(li.unit_price);
    if (!s(li.request_line_id)) {
      // direct purchase, no request
      directNo++;
      let description = s(li.description);
      let unit = s(li.unit);
      let itemId: number | null = null;
      if (s(li.item_id)) {
        const item = await one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=?", n(li.item_id), ctx.cid) || fail("A stock item is not of this company.");
        itemId = item.id; description = description || item.name;
        // The item was changed over to another unit after this LPO was written: the old quantity and price are not per the new one.
        if (unit && unit !== item.unit && hasAlt(item)) fail(`${item.name} is now bought in ${item.unit} (${ruleText(item)}). Remove this line, pick the item again, and write the quantity and the price per ${item.unit}.`);
        unit = item.unit;
      }
      const ref = `Direct line ${directNo}${description ? ` (${description})` : ""}`;
      if (!description) fail(`${ref}: describe the item.`);
      if (!UNITS.includes(unit)) fail(`${ref}: choose a unit.`);
      if (!(qty > 0)) fail(`${ref}: PO quantity must be above 0.`);
      if (!(price > 0)) fail(`${ref}: a unit price in AED is required.`);
      const other = await bySiteUnit(ctx.cid, description, unit);
      if (other) fail(`${ref}: this item is bought in ${other.unit} (${ruleText(other)}). Write the quantity and the price per ${other.unit}.`);
      return { kind: "direct", line: null, item_id: itemId, has_expiry: li.has_expiry && s(li.has_expiry) !== "0" && s(li.has_expiry) !== "false" ? 1 : 0, description, unit, qty, unit_price: price };
    }
    const l = await getLine(n(li.request_line_id), ctx.cid) || fail("A line is not on a request of this company.");
    if (seen.has(l.id)) fail("A line was picked twice.");
    seen.add(l.id);
    const ref = `${l.req_number} line ${l.line_no}`;
    if (l.status !== "to_buy" && !allowedOnPo.includes(l.id)) fail(`${ref}: only “Approved – to buy” lines can go on a PO.`);
    if (l.site_id !== site.id) fail(`${ref}: one PO delivers to one site; this line is for another site.`);
    if (!(qty > 0)) fail(`${ref}: PO quantity must be above 0.`);
    if (Math.abs(qty - Number(l.approved_qty)) <= SHOWN) qty = Number(l.approved_qty);
    if (qty > Number(l.approved_qty)) fail(`${ref}: PO quantity cannot be more than the approved ${qtyFmt(l.approved_qty)}.`);
    if (!(price > 0)) fail(`${ref}: a unit price in AED is required.`);
    return { kind: "request", line: l, description: l.description, unit: l.unit, qty, unit_price: price };
  };
  for (const li of lines) clean.push(await cleanOne(li)); // one at a time: numbering and "picked twice" depend on the order
  return {
    site_id: site.id as number, supplier_id: sup.id as number, payment_terms: s(h.payment_terms), delivery_date: s(h.delivery_date), contact_person: s(h.contact_person),
    quotation_ref: s(h.quotation_ref), quotation_date: s(h.quotation_date), notes: s(h.notes), vat_rate: vat, cc_emails: cleanCc(h.cc_emails, sup.email), lines: clean,
  };
}

async function insertPoLines(ctx: Ctx, poId: number, number: string, lines: CleanPoLine[], logRequests: boolean) {
  for (const l of lines) {
    if (l.kind === "request") {
      await run("INSERT INTO mr_po_lines (po_id, request_line_id, item_id, description, unit, qty, unit_price) VALUES (?,?,?,?,?,?,?)", poId, l.line.id, l.line.item_id || null, l.description, l.unit, l.qty, l.unit_price);
      await run("UPDATE mr_request_lines SET status='po_raised' WHERE id=?", l.line.id);
      if (logRequests) await log(ctx, "request", l.line.request_id, l.line.req_number, `Line ${l.line.line_no} on PO`, { note: `${number}: ${qtyFmt(l.qty)} ${l.unit} @ AED ${l.unit_price}` });
    } else {
      await run("INSERT INTO mr_po_lines (po_id, request_line_id, item_id, has_expiry, description, unit, qty, unit_price) VALUES (?,NULL,?,?,?,?,?,?)", poId, l.item_id, l.has_expiry, l.description, l.unit, l.qty, l.unit_price);
    }
  }
}

/**
 * One approval in the whole flow. Lines from a request were already approved to buy (after the stock check), so an LPO
 * made only of them needs no second approval: it goes to the supplier. A line bought directly (no request) has had no
 * approval at all, so an LPO with one goes to the purchase approver once.
 */
const needsPoApproval = (lines: { kind: string }[]) => lines.some((l) => l.kind === "direct");
const directCount = async (poId: number) => Number(await val("SELECT COUNT(*) FROM mr_po_lines WHERE po_id=? AND request_line_id IS NULL", poId));

/**
 * An approved LPO goes out: emailed to the supplier (LPO PDF attached, replies to whoever did the step), then marked Sent,
 * and Accounts get their copy. Without a supplier email, or with email off, it stays "Ready – email to supplier".
 */
async function sendOut(ctx: Ctx, poId: number): Promise<string> {
  const po = await getPo(poId, ctx.cid);
  const email = s(po.supplier_email);
  if (!email) return `${po.supplier_name} has no email address: add it on the supplier page and press “Email LPO to supplier”, or send the LPO yourself and press “Mark sent to supplier”.`;
  const r = await notifyPoToSupplier(ctx.cid, poId, ctx.who);
  if (!r.delivered) return `${r.notice} The LPO is ready to send: press “Mark sent to supplier” once it has gone.`;
  await run("UPDATE mr_pos SET status='sent', sent_at=? WHERE id=? AND status='approved'", now(), poId);
  await log(ctx, "po", poId, po.number, "LPO emailed to supplier", { note: email });
  return `${r.notice} ${await notifyPoToAccounts(ctx.cid, poId, ctx.who)}${await ccNotice(ctx, poId)}`;
}

/** The LPO's CC copies, once it has gone to the supplier (emailed by the app or marked sent by hand). */
async function ccNotice(ctx: Ctx, poId: number): Promise<string> {
  const r = await notifyPoCc(ctx.cid, poId, ctx.who);
  return r ? ` ${r}` : "";
}

/** After saving (not as a draft): either the one approval (direct purchases), or straight out to the supplier. */
async function releasePo(ctx: Ctx, poId: number, kind: "raised" | "edited"): Promise<string> {
  if (await directCount(poId) > 0) return `Waiting for purchase approval (it has items bought directly, with no approved request). ${await notifyPoForApproval(ctx.cid, poId, kind, ctx.who)}`;
  return await sendOut(ctx, poId);
}

export async function createPo(ctx: Ctx, header: PoHeaderIn, linesIn: PoLineIn[], asDraft = false): Promise<Result> {
  if (!poCanEdit(ctx.who)) fail("Only a manager, a request approver or a purchase approver can raise a PO.");
  const id = await tx(async () => {
    const p = await cleanPo(ctx, header, linesIn);
    const number = await nextNumber(`LPO-${year()}`);
    const status = asDraft ? "draft" : needsPoApproval(p.lines) ? "pending_approval" : "approved";
    const poId = (await run(
      `INSERT INTO mr_pos (company_id, number, site_id, supplier_id, status, payment_terms, delivery_date, contact_person, quotation_ref, quotation_date, notes, vat_rate, cc_emails, created_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ctx.cid, number, p.site_id, p.supplier_id, status, p.payment_terms, p.delivery_date, p.contact_person, p.quotation_ref, p.quotation_date, p.notes, p.vat_rate, p.cc_emails, ctx.who.id, now(),
    )).id;
    await insertPoLines(ctx, poId, number, p.lines, true);
    const direct = p.lines.filter((l) => l.kind === "direct").length;
    const next = asDraft ? "not sent yet" : status === "pending_approval" ? "waiting for purchase approval" : "lines already approved to buy, going to the supplier";
    await log(ctx, "po", poId, number, asDraft ? "PO saved as draft" : "PO raised", { note: `${p.lines.length} line(s)${direct ? `, ${direct} bought directly (no request)` : ""}, ${next}` });
    return poId;
  });
  const number = (await getPo(id, ctx.cid)).number;
  if (asDraft) return { id, notice: `PO ${number} saved as a draft. Nobody is emailed until you submit it.` };
  return { id, notice: `PO ${number} raised. ${await releasePo(ctx, id, "raised")}` };
}

export const PO_EDITABLE = ["draft", "pending_approval", "rejected", "approved"];

/** Editing a PO is allowed until it is sent. Saving releases it again (approval only for direct purchases); lines taken off go back to "to buy". */
export async function updatePo(ctx: Ctx, poId: number, header: PoHeaderIn, linesIn: PoLineIn[], asDraft = false): Promise<Result> {
  if (!poCanEdit(ctx.who)) fail("You cannot edit POs.");
  let wasDraft = false;
  await tx(async () => {
    const po = await getPo(poId, ctx.cid) || fail("PO not found.");
    if (!PO_EDITABLE.includes(po.status)) fail("A PO can be edited only until it is sent to the supplier.");
    // Its lines are on a goods-received note (a delivery that was rejected completely), and editing makes the lines new.
    if (Number(await val("SELECT COUNT(*) FROM mr_grns WHERE po_id=?", poId)) > 0) fail("A delivery was already logged on this PO, so it cannot be edited. Cancel it and raise a new one.");
    wasDraft = po.status === "draft";
    if (asDraft && !wasDraft) fail("Only a draft PO can be saved as a draft. This one was already submitted.");
    const old = await getPoLines(poId);
    const p = await cleanPo(ctx, header, linesIn, old.map((l: any) => l.request_line_id).filter(Boolean));
    if (p.site_id !== po.site_id) fail("A PO's site cannot be changed. Cancel it and raise a new one.");
    const keep = new Set(p.lines.flatMap((l) => (l.kind === "request" ? [l.line.id] : [])));
    for (const o of old) {
      if (o.request_line_id && !keep.has(o.request_line_id)) {
        await run("UPDATE mr_request_lines SET status='to_buy' WHERE id=?", o.request_line_id);
        await log(ctx, "po", poId, po.number, "Line taken off", { note: `${o.description} — back to “to buy”` });
      }
    }
    await run("DELETE FROM mr_po_lines WHERE po_id=?", poId);
    await insertPoLines(ctx, poId, po.number, p.lines, false);
    const fields = ["supplier_id", "payment_terms", "delivery_date", "contact_person", "quotation_ref", "quotation_date", "notes", "vat_rate", "cc_emails"] as const;
    for (const f of fields) if (String(po[f] ?? "") !== String((p as any)[f] ?? "")) await log(ctx, "po", poId, po.number, "PO edited", { field: f, old: po[f], new: (p as any)[f] });
    const status = asDraft ? "draft" : needsPoApproval(p.lines) ? "pending_approval" : "approved";
    await run(
      `UPDATE mr_pos SET supplier_id=?, payment_terms=?, delivery_date=?, contact_person=?, quotation_ref=?, quotation_date=?, notes=?, vat_rate=?, cc_emails=?,
       status=?, decided_by=NULL, decided_at=NULL, reject_reason=NULL WHERE id=?`,
      p.supplier_id, p.payment_terms, p.delivery_date, p.contact_person, p.quotation_ref, p.quotation_date, p.notes, p.vat_rate, p.cc_emails, status, poId,
    );
    const what = status === "pending_approval" ? "sent for purchase approval" : "going to the supplier";
    await log(ctx, "po", poId, po.number, asDraft ? "Draft saved" : wasDraft ? `Draft submitted — ${what}` : `PO edited — ${what}`, { note: `${p.lines.length} line(s)` });
  });
  if (asDraft) return { id: poId, notice: "Draft saved. Nobody is emailed until you submit it." };
  return { id: poId, notice: `${wasDraft ? "PO submitted." : "PO updated."} ${await releasePo(ctx, poId, wasDraft ? "raised" : "edited")}` };
}

/** A draft PO is released as it is: to the supplier, or (with direct purchases) to the purchase approver. */
export async function submitPoDraft(ctx: Ctx, poId: number): Promise<Result> {
  if (!poCanEdit(ctx.who)) fail("You cannot submit POs.");
  const po = await getPo(poId, ctx.cid) || fail("PO not found.");
  if (po.status !== "draft") fail("Only a draft PO can be submitted.");
  if (!(await getPoLines(poId)).length) fail("Add at least one line before submitting.");
  await tx(async () => {
    const status = await directCount(poId) > 0 ? "pending_approval" : "approved";
    await run("UPDATE mr_pos SET status=? WHERE id=?", status, poId);
    await log(ctx, "po", poId, po.number, status === "pending_approval" ? "Draft submitted for purchase approval" : "Draft submitted — going to the supplier");
  });
  return { id: poId, notice: `${po.number} submitted. ${await releasePo(ctx, poId, "raised")}` };
}

/** “Email LPO to supplier”: the first time for a ready LPO (e.g. after adding the supplier's email), or again for a sent one. */
export async function emailPoToSupplier(ctx: Ctx, poId: number): Promise<Result> {
  if (!poCanEdit(ctx.who)) fail("You cannot send POs.");
  const po = await getPo(poId, ctx.cid) || fail("PO not found.");
  if (po.status === "approved") return { id: poId, notice: await sendOut(ctx, poId) };
  if (!["sent", "confirmed", "partially_delivered"].includes(po.status)) fail("Only an approved or sent LPO can be emailed to the supplier.");
  if (!s(po.supplier_email)) fail(`${po.supplier_name} has no email address. Add it on the supplier page first.`);
  const r = await notifyPoToSupplier(ctx.cid, poId, ctx.who, true);
  if (r.delivered) await log(ctx, "po", poId, po.number, "LPO emailed to supplier again", { note: s(po.supplier_email) });
  return { id: poId, notice: r.notice };
}

export async function decidePo(ctx: Ctx, poId: number, approveIt: boolean, reasonIn: unknown, via = "app"): Promise<Result> {
  const reason = s(reasonIn);
  await tx(async () => {
    if (!await canDecidePo(ctx.cid, ctx.who)) fail("Only a purchase approver decides purchases (or a request approver when the company has no purchase approver).");
    const po = await getPo(poId, ctx.cid) || fail("PO not found.");
    if (po.status !== "pending_approval") fail("This PO is not waiting for purchase approval.");
    if (!approveIt && !reason) fail("A reason is required to reject a purchase.");
    await run("UPDATE mr_pos SET status=?, decided_by=?, decided_at=?, reject_reason=? WHERE id=?", approveIt ? "approved" : "rejected", ctx.who.id, now(), approveIt ? null : reason, poId);
    await replaceLinks("po", poId);
    await log(ctx, "po", poId, po.number, approveIt ? "Purchase approved" : "Purchase rejected", { note: `${reason}${via !== "app" ? ` (by ${via})` : ""}`.trim() || undefined });
  });
  const notice = await notifyPoDecided(ctx.cid, poId, ctx.who);
  // Approved: it goes to the supplier straight away (and Accounts get their copy).
  const out = approveIt ? await sendOut(ctx, poId) : "";
  return { id: poId, notice: `${approveIt ? "Purchase approved." : "Purchase rejected."} ${out} ${notice}`.replace(/\s+/g, " ").trim() };
}

/** Email 6 again ("send again"): new personal links for the purchase approvers; older links stop working. */
export async function resendPoEmail(ctx: Ctx, poId: number): Promise<Result> {
  if (!poCanEdit(ctx.who) && !await canDecidePo(ctx.cid, ctx.who)) fail("You cannot send PO emails.");
  const po = await getPo(poId, ctx.cid) || fail("PO not found.");
  if (po.status !== "pending_approval") fail("Only a PO waiting for purchase approval can be sent again.");
  await log(ctx, "po", poId, po.number, "Approval email sent again");
  return { id: poId, notice: await notifyPoForApproval(ctx.cid, poId, "again", ctx.who) };
}

export async function poTransition(ctx: Ctx, poId: number, to: "sent" | "confirmed" | "cancelled" | "closed", reasonIn?: unknown): Promise<Result> {
  const r = await poTransitionTx(ctx, poId, to, reasonIn);
  // Sent by hand (no supplier email, or sent outside the app): Accounts still get their copy of the LPO.
  if (to === "sent") r.notice = `${r.notice} ${await notifyPoToAccounts(ctx.cid, poId, ctx.who)}${await ccNotice(ctx, poId)}`;
  // Closed with everything that came already issued: the request may have nothing left to wait for.
  if (to === "closed") for (const rid of new Set((await getPoLines(poId)).map((l: any) => l.request_id).filter(Boolean))) r.notice = `${r.notice}${await closingAgent(ctx.cid, rid)}`;
  return r;
}

async function poTransitionTx(ctx: Ctx, poId: number, to: "sent" | "confirmed" | "cancelled" | "closed", reasonIn?: unknown): Promise<Result> {
  const reason = s(reasonIn);
  return await tx(async () => {
    if (!poCanEdit(ctx.who)) fail("You cannot change POs.");
    const po = await getPo(poId, ctx.cid) || fail("PO not found.");
    const lines = await getPoLines(poId);
    const received = lines.reduce((a: number, l: any) => a + Number(l.received_qty), 0);
    if (to === "sent") {
      if (po.status !== "approved") fail("“Sent” is refused until the purchase is approved.");
      await run("UPDATE mr_pos SET status='sent', sent_at=? WHERE id=?", now(), poId);
    } else if (to === "confirmed") {
      if (po.status !== "sent") fail("Only a PO sent to the supplier can be confirmed.");
      await run("UPDATE mr_pos SET status='confirmed', confirmed_at=? WHERE id=?", now(), poId);
    } else if (to === "cancelled") {
      if (received > 0) fail("Cancel is refused once any goods arrived.");
      if (po.paid_at) fail(`Accounts has already paid this LPO (payment ${po.payment_ref}), so it cannot be cancelled. Ask Accounts to settle it with the supplier.`);
      // "Partly delivered" with nothing received: an older LPO whose only delivery was rejected completely.
      if (!["draft", "pending_approval", "rejected", "approved", "sent", "confirmed", "partially_delivered"].includes(po.status)) fail("This PO can no longer be cancelled.");
      for (const l of lines) if (l.request_line_id && l.line_status === "po_raised") await run("UPDATE mr_request_lines SET status='to_buy' WHERE id=?", l.request_line_id);
      await run("UPDATE mr_pos SET status='cancelled', cancelled_at=? WHERE id=?", now(), poId);
      await replaceLinks("po", poId);
    } else if (to === "closed") {
      if (!["partially_delivered", "fully_delivered"].includes(po.status)) fail("Only a partly or fully delivered PO can be closed.");
      // Closing a partly delivered PO marks received lines Delivered (or Issued, when all that came already went to the
      // site) and the rest Cancelled.
      for (const l of lines) {
        if (!l.request_line_id) continue; // direct purchase: nothing on a request to update
        if (Number(l.received_qty) > 0) {
          if (l.line_status === "partially_delivered") {
            const done = readyQty({ ...await getLine(l.request_line_id, ctx.cid), status: "delivered" }) <= 0;
            await run("UPDATE mr_request_lines SET status=? WHERE id=?", done ? "issued" : "delivered", l.request_line_id);
          }
        } else if (["po_raised", "partially_delivered"].includes(l.line_status)) {
          await run("UPDATE mr_request_lines SET status='cancelled' WHERE id=?", l.request_line_id);
        }
      }
      await run("UPDATE mr_pos SET status='closed', closed_at=? WHERE id=?", now(), poId);
    }
    const label = { sent: "Sent to supplier", confirmed: "Confirmed by supplier", cancelled: "PO cancelled", closed: "PO closed" }[to];
    await log(ctx, "po", poId, po.number, label, { note: reason || undefined });
    return { id: poId, notice: `${po.number}: ${label}.` };
  });
}

/** Proforma invoice from the supplier against an LPO: saved on the PO and emailed to Accounts (with the file), for payment. */
export type ProformaIn = { file: string; original_name?: unknown; doc_ref?: unknown; amount?: unknown; notes?: unknown; kind?: unknown; /** Tax invoice: the delivery (GRN) it is for. */ grn_id?: unknown };

export async function uploadProforma(ctx: Ctx, poId: number, input: ProformaIn): Promise<Result> {
  if (s(input.kind) === "tax_invoice") return await uploadTaxInvoice(ctx, poId, input);
  const out = await tx(async () => {
    if (!canUploadProforma(ctx.who)) fail("Only whoever raises LPOs, or Accounts, can upload a proforma invoice.");
    const po = await getPo(poId, ctx.cid) || fail("PO not found.");
    if (!PO_OUT.includes(po.status)) fail("A proforma invoice can be uploaded once the LPO has been sent to the supplier.");
    if (!input.file) fail("Choose the proforma invoice file (PDF or photo).");
    const amountText = s(input.amount);
    const amount = amountText === "" ? null : n(amountText);
    if (amount !== null && !(amount > 0)) fail("Proforma amount must be above 0 (or leave it empty).");
    const ref = s(input.doc_ref);
    const docId = (await run(
      "INSERT INTO mr_po_docs (company_id, po_id, kind, file, original_name, doc_ref, amount, notes, uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      ctx.cid, poId, "proforma", input.file, s(input.original_name) || null, ref || null, amount, s(input.notes) || null, ctx.who.id, now(),
    )).id;
    await run("UPDATE mr_pos SET proforma_at=?, unpaid_reminded_at=NULL WHERE id=?", now(), poId);
    const again = Number(await val("SELECT COUNT(*) FROM mr_po_docs WHERE po_id=? AND kind='proforma'", poId)) > 1;
    await log(ctx, "po", poId, po.number, again ? "Revised proforma invoice uploaded" : "Proforma invoice uploaded",
      { note: [ref && `No. ${ref}`, amount !== null && `AED ${money(amount)}`, s(input.original_name)].filter(Boolean).join(" · ") || undefined });
    return { docId, number: po.number as string };
  });
  const notice = await notifyProforma(ctx.cid, poId, out.docId, ctx.who);
  return { id: poId, notice: `Proforma invoice saved on ${out.number}. ${notice}` };
}

// ---------- Accounts agent: the supplier's private upload link ----------
/** LPO statuses where the supplier may still upload: the LPO went out, and was not cancelled or rejected. */
const SUPPLIER_CAN_UPLOAD = PO_OUT;
export const SUPPLIER_DOC_KINDS = { proforma: "Proforma invoice", tax_invoice: "Tax invoice" } as const;
export type SupplierDocKind = keyof typeof SUPPLIER_DOC_KINDS;
const SUPPLIER_UPLOADS_MAX = 20;

/** The LPO behind a supplier link, or null (unknown link, Accounts agent off, or the LPO is no longer open to uploads). */
export async function poByToken(token: string) {
  if (!/^[\w-]{20,80}$/.test(token)) return null;
  const row = await one<any>("SELECT id, company_id FROM mr_pos WHERE supplier_token=?", token);
  if (!row || !await agentOn(row.company_id, "accounts")) return null;
  const po = await getPo(row.id, row.company_id);
  return po && SUPPLIER_CAN_UPLOAD.includes(po.status) ? po : null;
}

/**
 * The supplier uploads a proforma or tax invoice through the link (no sign-in). Saved on the LPO like a staff upload,
 * marked "Supplier (upload link)", and emailed to Accounts by the Accounts agent.
 */
export async function supplierUpload(token: string, kindIn: unknown, input: ProformaIn & { doc_date?: unknown }): Promise<Result> {
  const kind = s(kindIn) as SupplierDocKind;
  const out = await tx(async () => {
    const po = await poByToken(token) || fail("This upload link is not valid any more. Please reply to the LPO email instead.");
    if (!(kind in SUPPLIER_DOC_KINDS)) fail("Choose what you are uploading.");
    if (!input.file) fail("Choose the file (PDF or photo).");
    if (Number(await val("SELECT COUNT(*) FROM mr_po_docs WHERE po_id=? AND uploaded_by IS NULL", po.id)) >= SUPPLIER_UPLOADS_MAX) fail("Too many files were uploaded on this LPO. Please email the rest.");
    const ref = s(input.doc_ref);
    if (kind === "tax_invoice" && !ref) fail("Enter the tax invoice number.");
    const amountText = s(input.amount);
    const amount = amountText === "" ? null : n(amountText);
    if (amount !== null && !(amount > 0)) fail("The amount must be above 0 (or leave it empty).");
    if (kind === "tax_invoice" && amount === null) fail("Enter the tax invoice amount (AED, VAT included).");
    const date = s(input.doc_date);
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail("Enter the invoice date as a date.");
    const ctx = agentCtx(po.company_id, "accounts");
    const docId = (await run(
      "INSERT INTO mr_po_docs (company_id, po_id, kind, file, original_name, doc_ref, doc_date, amount, notes, uploaded_by, uploaded_via, uploaded_at) VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?)",
      po.company_id, po.id, kind, input.file, s(input.original_name) || null, ref || null, date || null, amount, s(input.notes).slice(0, 500) || null, "Supplier (upload link)", now(),
    )).id;
    if (kind === "proforma") await run("UPDATE mr_pos SET proforma_at=?, unpaid_reminded_at=NULL WHERE id=?", now(), po.id);
    const label = SUPPLIER_DOC_KINDS[kind];
    await log(ctx, "po", po.id, po.number, `${label} uploaded by the supplier`,
      { note: [ref && `No. ${ref}`, amount !== null && `AED ${money(amount)}`, s(input.original_name), "through the upload link"].filter(Boolean).join(" · ") });
    return { cid: po.company_id as number, poId: po.id as number, docId, label, number: po.number as string };
  });
  const by = { name: agentAs("accounts") };
  const notice = kind === "proforma" ? await notifyProforma(out.cid, out.poId, out.docId, by) : await notifyTaxInvoice(out.cid, out.poId, out.docId, by);
  console.log(`[accounts agent] ${out.number}: ${out.label} from the supplier. ${notice}`);
  return { id: out.poId, notice: `Thank you. Your ${out.label.toLowerCase()} for ${out.number} was received.` };
}

/** Saves a tax invoice on the LPO (inside a transaction). grnId: the delivery it came with; null: the whole LPO, or not known. */
async function addTaxInvoice(ctx: Ctx, po: any, input: ProformaIn, grnId: number | null): Promise<number> {
  if (!input.file) fail("Take a photo of the tax invoice, or choose the PDF.");
  const amountText = s(input.amount);
  const amount = amountText === "" ? null : n(amountText);
  if (amount !== null && !(amount > 0)) fail("Tax invoice amount must be above 0 (or leave it empty).");
  const ref = s(input.doc_ref).slice(0, 100);
  const grn = grnId ? await one<any>("SELECT number FROM mr_grns WHERE id=? AND po_id=?", grnId, po.id) || fail("Choose a delivery of this LPO.") : null;
  const docId = (await run(
    "INSERT INTO mr_po_docs (company_id, po_id, kind, file, original_name, doc_ref, amount, notes, uploaded_by, uploaded_at, grn_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ctx.cid, po.id, "tax_invoice", input.file, s(input.original_name) || null, ref || null, amount, s(input.notes) || null, ctx.who.id, now(), grnId,
  )).id;
  await log(ctx, "po", po.id, po.number, "Tax invoice uploaded", { note: [ref && `No. ${ref}`, grn && `for ${grn.number}`, amount !== null && `AED ${money(amount)}`, s(input.original_name)].filter(Boolean).join(" · ") || undefined });
  return docId;
}

/** Tax invoice uploaded by our side on the LPO (whoever buys or pays, or the store that received the goods): saved and emailed to Accounts. */
async function uploadTaxInvoice(ctx: Ctx, poId: number, input: ProformaIn): Promise<Result> {
  const out = await tx(async () => {
    const po = await getPo(poId, ctx.cid) || fail("PO not found.");
    if (!canUploadTaxInvoice(ctx.who, po.site_id)) fail("Only whoever raises LPOs, Accounts, or the store keeper of this store can upload a tax invoice.");
    if (!PO_OUT.includes(po.status)) fail("A tax invoice can be uploaded once the LPO has been sent to the supplier.");
    return { docId: await addTaxInvoice(ctx, po, input, n(input.grn_id) || null), number: po.number as string };
  });
  const notice = await notifyTaxInvoice(ctx.cid, poId, out.docId, ctx.who);
  return { id: poId, notice: `Tax invoice saved on ${out.number}. ${notice}` };
}

export async function logPayment(ctx: Ctx, poId: number, refIn: unknown): Promise<Result> {
  const ref = s(refIn);
  const r = await tx(async () => {
    if (!canLogPayment(ctx.who)) fail("Only Accounts (or an admin) logs payments.");
    const po = await getPo(poId, ctx.cid) || fail("PO not found.");
    if (!PO_OUT.includes(po.status)) fail("A payment can be logged only after the PO was sent.");
    if (!ref) fail("Payment reference is required.");
    await run("UPDATE mr_pos SET payment_ref=?, paid_at=?, paid_by=? WHERE id=?", ref, now(), ctx.who.id, poId);
    await log(ctx, "po", poId, po.number, po.payment_ref ? "Payment updated" : "Payment logged", { field: "payment_ref", old: po.payment_ref, new: ref });
    return { first: !po.payment_ref };
  });
  // First payment: purchasing and the store are told the supplier can now deliver.
  const notice = r.first ? await notifyPaid(ctx.cid, poId, ctx.who) : "";
  return { id: poId, notice: `Payment logged. ${notice}`.trim() };
}

// =====================================================================================
// Receiving (mr_receive), issuing (mr_issue), tool returns, closing
// =====================================================================================
export type ReceiveLineIn = { po_line_id: unknown; qty: unknown; rejected?: unknown; reject_reason?: unknown; batch_date?: unknown; expiry_date?: unknown };

export async function receive(ctx: Ctx, poId: number, head: { location: unknown; dn_ref?: unknown; photo?: string | null; gps?: GpsIn; /** The tax invoice the driver handed over, for this delivery. */ tax?: ProformaIn | null }, linesIn: ReceiveLineIn[]): Promise<Result> {
  let taxDoc = 0;
  const r = await stockTx(ctx, async () => {
    const po = await getPo(poId, ctx.cid) || fail("PO not found.");
    if (!keepsSite(ctx.who, po.site_id)) fail("Only the store keeper of the PO's site, or a manager, can receive.");
    if (!["approved", "sent", "confirmed", "partially_delivered"].includes(po.status)) fail("Goods can be received only on a PO that is approved, sent, confirmed or partly delivered.");
    const location = s(head.location);
    if (!location) fail("Say the exact unit, area or location where the goods were placed.");
    const gps = checkGps(await one<any>("SELECT * FROM mr_sites WHERE id=?", po.site_id), head.gps || {}, fail);
    const poLines = new Map((await getPoLines(poId)).map((l: any) => [l.id, l]));
    const work = linesIn
      .map((li) => ({ li, qty: s(li.qty) === "" ? 0 : n(li.qty), rej: s(li.rejected) === "" ? 0 : n(li.rejected) }))
      .filter((w) => w.qty > 0 || w.rej > 0 || Number.isNaN(w.qty) || Number.isNaN(w.rej));
    if (!work.length) fail("Enter a quantity received (or rejected) for at least one line.");
    if (new Set(work.map((w) => Number(w.li.po_line_id))).size !== work.length) fail("The same PO line is listed twice in this delivery. Enter it once.");
    const number = await nextNumber(`GRN-${year()}`);
    const grnId = (await run(
      `INSERT INTO mr_grns (company_id, number, po_id, site_id, location, dn_ref, photo, received_by, created_at,
         gps_lat, gps_lng, gps_accuracy, gps_at, gps_distance_m, gps_check, gps_reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ctx.cid, number, poId, po.site_id, location, s(head.dn_ref), head.photo || null, ctx.who.id, now(),
      gps.lat, gps.lng, gps.accuracy, gps.at, gps.distance, gps.check, gps.reason,
    )).id;
    if (head.tax && (head.tax.file || s(head.tax.doc_ref) || s(head.tax.amount))) taxDoc = await addTaxInvoice(ctx, po, head.tax, grnId);
    if (gps.check === "away") await log(ctx, "po", poId, po.number, "Received away from the site", { note: `${number}: ${gpsText({ gps_check: gps.check, gps_distance_m: gps.distance, gps_reason: gps.reason })}` });
    const notes: string[] = [];
    for (const w of work) {
      const { li, rej } = w;
      const pl = poLines.get(n(li.po_line_id)) || fail("A line is not on this PO.");
      if (!(w.qty >= 0) || !(rej >= 0)) fail(`${pl.description}: quantities cannot be negative.`);
      const remaining = Number(pl.qty) - Number(pl.received_qty);
      if (w.qty > 0 && remaining > 0 && Math.abs(w.qty - remaining) <= SHOWN) w.qty = remaining; // 0.667 on the screen is all of 0.666667
      const qty = w.qty;
      if (qty > remaining + 1e-9) fail(`${pl.description}: only ${qtyFmt(remaining)} ${pl.unit} is still to come.`);
      const reason = s(li.reject_reason);
      if (rej > 0 && !reason) fail(`${pl.description}: a rejected quantity needs a reason (e.g. wet bags).`);
      const batch = s(li.batch_date);
      const expiry = s(li.expiry_date);
      if (pl.has_expiry && qty > 0) {
        if (!batch && !expiry) fail(`${pl.description}: shelf-life item — enter a batch/manufacture date or an expiry date.`);
        if (expiry && expiry < today()) fail(`${pl.description}: expired goods (expiry ${expiry}) are refused.`);
      }
      await run(
        "INSERT INTO mr_grn_lines (grn_id, po_line_id, qty_received, qty_rejected, reject_reason, batch_date, expiry_date) VALUES (?,?,?,?,?,?,?)",
        grnId, pl.id, qty, rej, reason || null, batch || null, expiry || null,
      );
      if (qty > 0 && !pl.request_line_id) {
        // direct purchase: straight into the site's store
        let itemId = pl.item_id || await matchItem(ctx.cid, pl.description, pl.unit);
        if (!itemId) {
          itemId = (await run("INSERT INTO mr_items (company_id, name, unit, created_at) VALUES (?,?,?,?)", ctx.cid, pl.description, pl.unit, now())).id;
          await log(ctx, "stock", itemId!, pl.description, "Stock item created", { note: `From ${po.number} (direct purchase)` });
        }
        await ledger(ctx, itemId!, po.site_id, "in", qty, `${number} on ${po.number} (direct purchase)`, { type: "grn", id: grnId });
        await run("UPDATE mr_po_lines SET received_qty=?, item_id=? WHERE id=?", Number(pl.received_qty) + qty, itemId, pl.id);
      } else if (qty > 0) {
        const line = await getLine(pl.request_line_id, ctx.cid);
        const itemId = await ensureItem(ctx, line);
        await ledger(ctx, itemId, po.site_id, "in", qty, `${number} on ${po.number}`, { type: "grn", id: grnId, lineId: line.id });
        const newPoRec = Number(pl.received_qty) + qty;
        await run("UPDATE mr_po_lines SET received_qty=? WHERE id=?", newPoRec, pl.id);
        const lineRec = Number(line.received_qty) + qty;
        const full = newPoRec >= Number(pl.qty) - 1e-9;
        await run("UPDATE mr_request_lines SET received_qty=?, status=? WHERE id=?", lineRec, full ? "delivered" : "partially_delivered", line.id);
        await log(ctx, "request", line.request_id, line.req_number, `Line ${line.line_no} ${full ? "delivered" : "partly delivered"}`, { note: `${number}: ${qtyFmt(qty)} ${pl.unit} received at ${location}` });
      }
      notes.push(`${pl.description}: ${qtyFmt(qty)} received${rej ? `, ${qtyFmt(rej)} rejected (${reason})` : ""}`);
    }
    const after = await getPoLines(poId);
    const allIn = after.every((l: any) => Number(l.received_qty) >= Number(l.qty) - 1e-9);
    // Everything rejected and nothing accepted so far: the PO stays as it was, so it can be received again or cancelled.
    const anyIn = after.some((l: any) => Number(l.received_qty) > 0);
    // A truck came, so the supplier has the LPO, even if nobody pressed "Mark sent".
    await run("UPDATE mr_pos SET status=?, sent_at=COALESCE(sent_at, ?) WHERE id=?", allIn ? "fully_delivered" : anyIn ? "partially_delivered" : po.status === "approved" ? "sent" : po.status, now(), poId);
    await log(ctx, "po", poId, po.number, `Goods received (${number})`, { note: `${notes.join("; ")} · placed at ${location}${s(head.dn_ref) ? ` · DN ${s(head.dn_ref)}` : ""}` });
    if (allIn) return { id: grnId, notice: `${number} saved. PO is now Fully Delivered.` };
    if (!anyIn) return { id: grnId, notice: `${number} saved. Nothing was accepted, so ${po.number} is still open: receive the next delivery${po.paid_at ? "" : ", or purchasing can cancel it"}. ${await notifyAllRejected(ctx, po, number, notes)}` };
    // Part delivery: say what is still to come, here and by email, so the next truck is expected.
    const rest = after.filter((l: any) => Number(l.received_qty) < Number(l.qty) - 1e-9)
      .map((l: any) => `${qtyFmt(Number(l.qty) - Number(l.received_qty))} ${l.unit} ${l.description}`).join(", ");
    const arrived = new Map(work.filter((w) => w.qty > 0).map((w) => [n(w.li.po_line_id), w.qty] as [number, number]));
    const mail = await notifyPartDelivery(ctx.cid, poId, number, arrived, ctx.who);
    await log(ctx, "po", poId, po.number, "Part delivery: more to come", { note: `Still to come: ${rest}. ${mail}` });
    return { id: grnId, notice: `${number} saved. PART delivery: still to come ${rest}. ${mail}` };
  });
  if (taxDoc) r.notice = `${r.notice} Tax invoice saved. ${await notifyTaxInvoice(ctx.cid, poId, taxDoc, ctx.who)}`;
  return r;
}

/** A whole delivery was turned away: whoever raised the LPO and the coordinators decide what happens next. */
async function notifyAllRejected(ctx: Ctx, po: any, grnNumber: string, notes: string[]): Promise<string> {
  const people = [(await userById(po.created_by))!, ...await usersWithRole(ctx.cid, "coordinator")].filter(Boolean);
  const subject = `Delivery rejected: ${po.number} · ${po.supplier_name}`;
  return await sendToMany(ctx.cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
    <p>The store did not accept anything from this delivery on <b>${esc(po.number)}</b> to ${esc(po.store_name)} (${esc(grnNumber)}): ${esc(notes.join("; "))}.</p>
    <p>The LPO is still open. ${po.paid_at ? "It is already paid, so it cannot be cancelled: ask the supplier to deliver again." : "Ask the supplier to deliver again, or cancel the LPO: its request lines then go back to “to buy”."}</p>
    ${button(`${APP_URL}/pos/${po.id}`, "Open LPO")}`),
    { by: ctx.who, nobody: "nobody who raised the LPO or coordinates has an email", what: "rejected-delivery" });
}

/** shown_qty: how much the form said would go out (more may have been delivered since it was opened). */
export type GinLineIn = { line_id: unknown; expected_return?: unknown; spec?: unknown; remarks?: unknown; shown_qty?: unknown };
export type GinIn = {
  request_id: unknown; lines: GinLineIn[]; location: unknown; /** The floor chosen: its id, "other", or "" (not chosen). Left out: the floor the location names. */ floor?: unknown; cost_code?: unknown; department?: unknown;
  received_by?: unknown; signature?: string | null; source_site_id?: unknown; transfer_note?: unknown; notes?: unknown; gps?: GpsIn;
};

/** Issue one or more lines of a request to site, as one Goods Issue Note (GIN). Stock leaves the site's store, or another store (transfer). */
export async function issueGin(ctx: Ctx, input: GinIn): Promise<Result> {
  const r = await issueGinTx(ctx, input);
  if (r.id) r.notice = `${r.notice || ""}${await closingAgent(ctx.cid, r.id)}`;
  return r;
}
async function issueGinTx(ctx: Ctx, input: GinIn): Promise<Result> {
  return await stockTx(ctx, async () => {
    const req = await getRequest(n(input.request_id), ctx.cid) || fail("Request not found.");
    if (!keepsSite(ctx.who, req.site_id)) fail("Only the store keeper of this site, or a manager, can issue.");
    if (req.closed_at) fail("This request is closed.");
    const { floorId, location } = await placeOf(req.site_id, input.floor, s(input.location));
    if (!location) fail("Say the exact unit, area or location it goes to.");
    const picked = (input.lines || []).filter((li) => s(li.line_id));
    if (!picked.length) fail("Tick at least one line to issue.");
    const site = await siteOf(ctx, req.site_id);
    const srcId = s(input.source_site_id) ? n(input.source_site_id) : req.site_id;
    const from = srcId === req.site_id ? site : await siteOf(ctx, srcId);
    if (from.id !== site.id && !keepsSite(ctx.who, from.id)) fail(`Only the store keeper of ${from.store_name}, or a manager, can issue from it.`);
    const gps = checkGps(site, input.gps || {}, fail);
    const number = await nextNumber(`GIN-${site.code}-${year()}`);
    const ginId = (await run(
      `INSERT INTO mr_gins (company_id, number, request_id, site_id, source_site_id, transfer_note, location, cost_code, department, issue_status,
         received_by_name, signature, notes, issued_by, created_at, gps_lat, gps_lng, gps_accuracy, gps_at, gps_distance_m, gps_check, gps_reason, floor_id)
       VALUES (?,?,?,?,?,?,?,?,?,'full',?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ctx.cid, number, req.id, site.id, from.id === site.id ? null : from.id, from.id === site.id ? null : s(input.transfer_note) || null, location,
      s(input.cost_code) || req.project_ref || null, s(input.department) || null, s(input.received_by) || req.requester_name, input.signature || null, s(input.notes) || null,
      ctx.who.id, now(), gps.lat, gps.lng, gps.accuracy, gps.at, gps.distance, gps.check, gps.reason, floorId,
    )).id;
    const done: string[] = [];
    const seen = new Set<number>();
    for (const li of picked) {
      const l = await getLine(n(li.line_id), ctx.cid) || fail("Line not found.");
      if (l.request_id !== req.id || seen.has(l.id)) fail("A line can be issued once, on its own request.");
      seen.add(l.id);
      if (!ISSUABLE_LINE.includes(l.status)) fail("Only lines that are In Stock or Delivered can be issued.");
      if (!l.item_id) fail("Link the line to a stock item first.");
      const part = l.status === "partially_delivered"; // more is expected on the LPO: the line stays open after this GIN
      if (part && l.is_tool) fail(`${l.description}: only a part of these tools has arrived. Issue them when the rest is in, or after the LPO is closed.`);
      const qty = readyQty(l);
      if (!(qty > 0)) fail(part ? `${l.description}: everything that arrived was already issued. Issue the rest when it is delivered.` : "Nothing to issue on this line.");
      // A form left open while more came in would book out more than was handed over.
      if (s(li.shown_qty) && Math.abs(n(li.shown_qty) - qty) > 1e-6) fail(`${l.description}: the quantity to issue is now ${qtyFmt(qty)} ${l.unit}, not ${qtyFmt(n(li.shown_qty))}. Check it, then issue again.`);
      const before = Number(l.issued_qty) || 0; // from an earlier part delivery
      // The line keeps every place its parts went to; each GIN has its own.
      const places = before && s(l.issue_location) ? s(l.issue_location).split(" + ") : [];
      const bal = await balance(l.item_id, from.id);
      if (bal < qty - 1e-9) fail(`${from.store_name} holds only ${qtyFmt(bal)} ${l.unit} of ${l.description}; line ${l.line_no} needs ${qtyFmt(qty)}.`);
      if (from.id !== site.id) { // another store: what it keeps for its own requests stays there
        const free = await freeStock(l.item_id, from.id);
        if (free < qty - 1e-9) fail(`${from.store_name} has only ${qtyFmt(Math.max(0, free))} ${l.unit} of ${l.description} free; the rest is kept for its own requests.`);
      }
      const isTool = !!l.is_tool;
      const due = s(li.expected_return);
      if (isTool) {
        if (!due) fail("A tool needs an expected return date.");
        if (due < today()) fail("The expected return date cannot be in the past.");
      }
      const fromNote = from.id === site.id ? "" : ` from ${from.store_name}`;
      await ledger(ctx, l.item_id, from.id, "out", -qty, `Issued on ${l.req_number} (${number}) to ${location}${fromNote}`, { type: "request", id: l.request_id, lineId: l.id });
      await run(
        "UPDATE mr_request_lines SET status=?, issued_qty=?, issue_location=?, issued_at=?, issued_by=?, expected_return=? WHERE id=?",
        part ? l.status : isTool ? "tools_out" : "issued", before + qty, [...new Set([...places, location])].join(" + "), now(), ctx.who.id, isTool ? due : null, l.id,
      );
      const approved = Number(l.approved_qty ?? l.qty);
      const remarks = [s(li.remarks), approved < Number(l.qty) ? `approved ${qtyFmt(approved)} of ${qtyFmt(l.qty)}` : "",
        before ? `${qtyFmt(before)} issued earlier` : "", part ? "part delivery, more to come" : ""].filter(Boolean).join("; ");
      await run("INSERT INTO mr_gin_lines (gin_id, request_line_id, item_id, description, spec, unit, qty_requested, qty_issued, balance, expected_return, remarks) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        ginId, l.id, l.item_id, l.description, s(li.spec) || null, l.unit, Number(l.qty), qty, Math.max(0, approved - before - qty), isTool ? due : null, remarks || null);
      await log(ctx, "request", l.request_id, l.req_number, `Line ${l.line_no} ${isTool ? "tool issued" : part ? "part issued" : "issued"}`, { note: `${qtyFmt(qty)} ${l.unit} ${l.description} to ${location}${fromNote} on ${number}${isTool ? `, due back ${due}` : ""}` });
      done.push(`${qtyFmt(qty)} ${l.unit}${picked.length > 1 ? ` ${l.description}` : ""}`);
    }
    // Partial: other lines of the request are still waiting to be issued (balance open against the MRF).
    const open = (await getLines(req.id)).filter((x) => !FINAL_LINE.includes(x.status) && x.status !== "tools_out" && !["rejected", "cancelled"].includes(x.status));
    await run("UPDATE mr_gins SET issue_status=? WHERE id=?", open.length ? "partial" : "full", ginId);
    await log(ctx, "request", req.id, req.number, "Goods Issue Note", { note: `${number}: ${picked.length} line(s) to ${location}${from.id === site.id ? "" : ` from ${from.store_name}`}${open.length ? `, ${open.length} line(s) still open` : ", full issue"}${gps.check === "away" ? ` · ${gpsText({ gps_check: gps.check, gps_distance_m: gps.distance, gps_reason: gps.reason })}` : ""}` });
    return { id: req.id, notice: `Issued ${done.join(", ")} to ${location}. ${number} created.`, ginId } as Result;
  });
}

/** One line on its own (kept for the email links and older callers): still makes a GIN. */
export async function issueLine(ctx: Ctx, lineId: number, input: { location: unknown; expected_return?: unknown }): Promise<Result> {
  const l = await getLine(lineId, ctx.cid) || fail("Line not found.");
  if (!keepsSite(ctx.who, l.site_id)) fail("Only the store keeper of this site, or a manager, can issue.");
  return await issueGin(ctx, { request_id: l.request_id, lines: [{ line_id: lineId, expected_return: input.expected_return }], location: input.location });
}

// =====================================================================================
// Goods out: given out of a store with no request, to a site area, an employee or an outside person. Materials are used up.
// Every tool has a return date and must come back: good (in stock again), damaged (a complaint opens) or lost (written off).
// =====================================================================================
export type IssueTo = "site" | "employee" | "outside";
export const ISSUE_TO: Record<IssueTo, string> = { site: "Site", employee: "Employee", outside: "Outside person" };
export type DirectIssueIn = {
  site_id: unknown; to_kind: unknown; /** As in GinIn. */ floor?: unknown; location?: unknown; purpose?: unknown; expected_return?: unknown; notes?: unknown;
  borrower_id?: unknown; name?: unknown; emp_no?: unknown; eid_no?: unknown; phone?: unknown; company_name?: unknown; eid_file?: string | null;
  /** unit: the item's own unit, or its second one (wheelbarrow). */
  lines: { item_id: unknown; qty: unknown; unit?: unknown }[];
};

/** The person: picked from the list, or new (an employee by name or employee no.; an outside person with their Emirates ID). */
async function borrowerFor(ctx: Ctx, kind: IssueTo, input: DirectIssueIn): Promise<number | null> {
  if (kind === "site") return null;
  const picked = n(input.borrower_id);
  let b = picked > 0 ? await one<any>("SELECT * FROM mr_borrowers WHERE id=? AND company_id=? AND kind=?", picked, ctx.cid, kind) || fail("Choose the person again.") : null;
  // What was typed now; the person on file (picked, or found by employee ID / Emirates ID / name) fills the gaps.
  const typed = { name: s(input.name).slice(0, 191), empNo: s(input.emp_no).slice(0, 60), eidNo: s(input.eid_no).replace(/\s+/g, "").slice(0, 40) };
  if (kind === "employee") {
    if (!b && typed.empNo) b = await one<any>("SELECT * FROM mr_borrowers WHERE company_id=? AND kind='employee' AND emp_no=?", ctx.cid, typed.empNo);
    if (!b && typed.name && !typed.empNo) b = await one<any>("SELECT * FROM mr_borrowers WHERE company_id=? AND kind='employee' AND LOWER(name)=LOWER(?) AND (emp_no IS NULL OR emp_no='')", ctx.cid, typed.name);
  } else {
    if (typed.eidNo && !/^[0-9-]{6,20}$/.test(typed.eidNo)) fail("The Emirates ID number has only digits (784-XXXX-XXXXXXX-X).");
    if (!b && typed.eidNo) b = await one<any>("SELECT * FROM mr_borrowers WHERE company_id=? AND kind='outside' AND eid_no=?", ctx.cid, typed.eidNo);
  }
  // Found by its number, but another name: a number typed wrong must not turn one person into another.
  const words = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (b && !(picked > 0) && typed.name && b.name !== b.emp_no && !words(typed.name).some((w) => words(b!.name).includes(w)))
    fail(`This ${kind === "employee" ? "employee ID" : "Emirates ID number"} is already on file for ${b.name}. Check the number, or choose ${b.name} from the list.`);
  const name = typed.name || b?.name || "";
  const empNo = typed.empNo || b?.emp_no || "";
  const eidNo = typed.eidNo || b?.eid_no || "";
  const phone = s(input.phone).slice(0, 40) || b?.phone || "";
  const company = s(input.company_name).slice(0, 191) || b?.company_name || "";
  if (kind === "employee" && !name && !empNo) fail("Write the employee's name or employee ID.");
  if (kind === "outside") {
    if (!name) fail("Write the outside person's full name.");
    if (!input.eid_file && !b?.eid_file) fail("Upload a photo of the outside person's Emirates ID.");
  }
  const file = input.eid_file || b?.eid_file || null;
  const label = name || empNo;
  if (b) {
    await run("UPDATE mr_borrowers SET name=?, emp_no=?, eid_no=?, eid_file=?, phone=?, company_name=?, updated_at=? WHERE id=?",
      label, empNo || null, eidNo || null, file, phone || null, company || null, now(), b.id);
    return b.id;
  }
  return (await run("INSERT INTO mr_borrowers (company_id, kind, name, emp_no, eid_no, eid_file, phone, company_name, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ctx.cid, kind, label, empNo || null, eidNo || null, file, phone || null, company || null, ctx.who.id, now())).id;
}

export async function directIssue(ctx: Ctx, input: DirectIssueIn): Promise<Result> {
  return await stockTx(ctx, async () => {
    const site = await siteOf(ctx, n(input.site_id));
    if (!keepsSite(ctx.who, site.id)) fail("Only the store keeper of this store, or a manager, can issue from it.");
    const kind = s(input.to_kind) as IssueTo;
    if (!ISSUE_TO[kind]) fail("Choose who it goes to: a site, an employee or an outside person.");
    const { floorId, location } = await placeOf(site.id, input.floor, s(input.location).slice(0, 300));
    if (kind === "site" && !location) fail("Write where on site it goes (building, floor, area).");
    const want = new Map<number, { q: number; unit: unknown }[]>();
    for (const l of input.lines || []) {
      const id = n(l.item_id), q = n(l.qty);
      if (!id && !q) continue;
      if (!id) fail("Choose the item for every line.");
      if (!(q > 0)) fail("Every line needs a quantity above 0.");
      want.set(id, [...(want.get(id) || []), { q, unit: l.unit }]);
    }
    if (!want.size) fail("Add at least one item.");
    const items: any[] = [];
    for (const [id, typed] of want) {
      const item = await one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=? AND hidden=0", id, ctx.cid) || fail("An item is no longer on the stock list.");
      const free = await freeStock(id, site.id);
      const q = snap(item, typed.reduce((t, x) => t + inStockUnit(item, x.q, x.unit), 0), free, typed.some((x) => s(x.unit) !== item.alt_unit));
      if (q > free + 1e-9) fail(`${item.name}: only ${qtyBoth(item, Math.max(0, free))} free in ${site.store_name} (the rest is kept for open requests).`);
      items.push({ ...item, qty: q });
    }
    const tools = items.some((i) => i.is_tool);
    const due = tools ? s(input.expected_return) : "";
    if (tools && !due) fail("Every tool must come back: choose the return date.");
    if (tools) checkDue(due);
    const borrower = await borrowerFor(ctx, kind, input);
    const number = await nextNumber(`ISS-${site.code}-${year()}`);
    const id = (await run(
      "INSERT INTO mr_issues (company_id, number, site_id, to_kind, borrower_id, location, purpose, expected_return, notes, issued_by, issued_at, closed_at, floor_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ctx.cid, number, site.id, kind, borrower, location || null, s(input.purpose).slice(0, 300) || null, due || null,
      s(input.notes).slice(0, 1000) || null, ctx.who.id, now(), tools ? null : now(), floorId,
    )).id;
    const who = borrower ? (await one<any>("SELECT name FROM mr_borrowers WHERE id=?", borrower)).name : location;
    for (const i of items) {
      await run("INSERT INTO mr_issue_lines (issue_id, item_id, qty, is_tool) VALUES (?,?,?,?)", id, i.id, i.qty, i.is_tool ? 1 : 0);
      await ledger(ctx, i.id, site.id, "issue", -i.qty, `${number}: ${i.is_tool ? "tool out" : "given"} to ${who} (${ISSUE_TO[kind]})${borrower && floorId ? `, ${location}` : ""}${hasAlt(i) ? ` · ${qtyBoth(i, i.qty)}` : ""}`, { type: "issue", id });
    }
    await log(ctx, "issue", id, number, tools ? "Tool issued" : "Material issued", { note: `${items.map((i) => `${i.name} ${qtyBoth(i, i.qty)}`).join(", ")} to ${who} (${ISSUE_TO[kind]})${borrower && location ? `, ${location}` : ""}${due ? ` · due back ${due}` : ""}` });
    return { id, notice: `${number}: given to ${who}.${!tools ? "" : items.every((i) => i.is_tool) ? ` It must come back by ${fmtDate(due)}.` : ` The tools must come back by ${fmtDate(due)}.`}` };
  });
}

export type ToolBackIn = { qty?: unknown; condition: unknown; note?: unknown; photo?: string | null };
const checkDue = (due: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due))) fail("The return date is not a valid date.");
  if (due < today()) fail("The return date has already passed.");
};
/** What was filled in when a tool comes back: how many (blank = all of them), how it is, a note and a photo. */
function toolBack(input: ToolBackIn, out: number, unit: string) {
  const q = s(input.qty) === "" ? out : n(input.qty);
  if (!(q > 0)) fail("Write how many came back.");
  if (q > out + 1e-9) fail(`Only ${qtyFmt(out)} ${unit} are still out.`);
  const cond = s(input.condition).toLowerCase();
  if (!["good", "damaged", "lost"].includes(cond)) fail("Choose the condition: good, damaged or lost.");
  const note = s(input.note).slice(0, 300);
  if (cond !== "good" && !note) fail(cond === "lost" ? "Write what happened (who lost it, where)." : "Write what is damaged.");
  // A tool that came back is photographed as it came back (a lost one cannot be).
  const photo = cond === "lost" ? "" : s(input.photo);
  if (cond !== "lost" && !photo) fail("Take a photo of the tool as it came back.");
  return { q, cond, note, photo: photo || null };
}
/** For the history and the message on screen. */
const backText = (cond: string, complaint: string) => (cond === "good" ? "back in stock" : cond === "lost" ? "written off" : `complaint ${complaint} opened`);

/** A tool given out without a request (or part of it) comes back: good goes into stock, damaged opens a complaint, lost is written off. */
export async function returnDirect(ctx: Ctx, lineId: number, input: ToolBackIn): Promise<Result> {
  return await stockTx(ctx, async () => {
    const l = await one<any>(
      `SELECT l.*, i.number, i.site_id, i.company_id, i.id issue_id, i.expected_return, i.location, b.name person, it.name item_name, it.unit FROM mr_issue_lines l
       JOIN mr_issues i ON i.id=l.issue_id JOIN mr_items it ON it.id=l.item_id LEFT JOIN mr_borrowers b ON b.id=i.borrower_id WHERE l.id=? AND i.company_id=?`, lineId, ctx.cid) || fail("Line not found.");
    if (!keepsSite(ctx.who, l.site_id)) fail("Only the store keeper of this store, or a manager, can log a return.");
    if (!l.is_tool) fail("Materials are used up when issued; only tools and equipment come back.");
    const out = Number(l.qty) - Number(l.returned_qty) - Number(l.lost_qty);
    if (out <= 1e-9) fail("Everything on this line is already back.");
    const { q, cond, note, photo } = toolBack(input, out, l.unit);
    let tc = "";
    if (cond === "good") await ledger(ctx, l.item_id, l.site_id, "return", q, `${l.number}: tool back`, { type: "issue", id: l.issue_id });
    if (cond === "damaged") tc = (await openComplaint(ctx, { item_id: l.item_id, site_id: l.site_id, qty: q, problem: note, photo, source: "issue", ref_id: l.issue_id, ref_number: l.number, person: l.person || l.location })).number;
    await run(`UPDATE mr_issue_lines SET ${cond === "lost" ? "lost_qty=lost_qty+?" : "returned_qty=returned_qty+?"} WHERE id=?`, q, lineId);
    await run("INSERT INTO mr_issue_returns (line_id, qty, cond, restocked, note, photo, returned_by, returned_at) VALUES (?,?,?,?,?,?,?,?)", lineId, q, cond, cond === "good" ? 1 : 0, note || null, photo, ctx.who.id, now());
    const open = Number(await val("SELECT COUNT(*) FROM mr_issue_lines WHERE issue_id=? AND is_tool=1 AND qty - returned_qty - lost_qty > 1e-9", l.issue_id));
    if (!open) await run("UPDATE mr_issues SET closed_at=? WHERE id=? AND closed_at IS NULL", now(), l.issue_id);
    const late = s(l.expected_return);
    const lateNote = late && today() > late ? ` LATE (due ${late})` : "";
    await log(ctx, "issue", l.issue_id, l.number, cond === "lost" ? "Tool lost" : `Tool back${lateNote}`, {
      note: `${l.item_name} ${qtyFmt(q)} ${l.unit} · ${cond} · ${backText(cond, tc)}${note ? ` · ${note}` : ""}`,
    });
    return { id: l.issue_id, done: !open, notice: `${l.item_name}: ${qtyFmt(q)} ${l.unit} ${cond === "lost" ? "marked lost" : cond === "good" ? "back in stock" : `back. Complaint ${tc} is open until it is fixed`}.${open ? "" : ` ${l.number} is complete.`}` };
  });
}

/** The person keeps the tool longer: a new return date, and the reminders start again. source: "issue" (its id) or "request" (the line's id). */
export async function extendTool(ctx: Ctx, source: "issue" | "request", id: number, date: unknown): Promise<Result> {
  return await tx(async () => {
    const x = source === "issue"
      ? await one<any>("SELECT id, site_id, number, expected_return, closed_at FROM mr_issues WHERE id=? AND company_id=?", id, ctx.cid)
      : await one<any>("SELECT l.id, r.site_id, r.number, r.id req_id, l.expected_return, l.description, CASE WHEN l.status='tools_out' THEN NULL ELSE 'x' END closed_at FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id WHERE l.id=? AND r.company_id=?", id, ctx.cid);
    if (!x) fail("Tool not found.");
    if (!keepsSite(ctx.who, x.site_id)) fail("Only the store keeper of this store, or a manager, can change the return date.");
    if (x.closed_at) fail("Nothing is out any more.");
    const due = s(date);
    if (!due) fail("Choose the new return date.");
    checkDue(due);
    if (source === "issue") await run("UPDATE mr_issues SET expected_return=?, overdue_stage=0 WHERE id=?", due, id);
    else await run("UPDATE mr_request_lines SET expected_return=?, overdue_stage=0, overdue_alert_sent=NULL WHERE id=?", due, id);
    await log(ctx, source, x.req_id ?? x.id, x.number, "Return date changed", { field: "expected_return", old: x.expected_return, new: due, ...(x.description ? { note: x.description } : {}) });
    return { id, notice: `Return date is now ${fmtDate(due)}.` };
  });
}

// ---------- tool complaints ----------
type ComplaintIn = { item_id: number; site_id: number; qty: number; problem: string; photo: string | null; source: "store" | "issue" | "request"; ref_id?: number | null; ref_number?: string | null; person?: string | null };
/** Opens a complaint. The tool is not in stock while it is open: the caller takes it out, or it never went back in. */
async function openComplaint(ctx: Ctx, c: ComplaintIn): Promise<{ id: number; number: string }> {
  const site = await siteOf(ctx, c.site_id);
  const number = await nextNumber(`TC-${site.code}-${year()}`);
  const id = (await run(
    "INSERT INTO mr_tool_complaints (company_id, number, item_id, site_id, qty, problem, photo, source, ref_id, ref_number, person, status, reported_by, reported_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'reported',?,?)",
    ctx.cid, number, c.item_id, c.site_id, c.qty, c.problem, c.photo, c.source, c.ref_id ?? null, c.ref_number ?? null, c.person ?? null, ctx.who.id, now(),
  )).id;
  const item = await one<any>("SELECT name, unit FROM mr_items WHERE id=?", c.item_id);
  await log(ctx, "complaint", id, number, "Tool complaint", { note: `${item!.name} ${qtyFmt(c.qty)} ${item!.unit}: ${c.problem}${c.ref_number ? ` (came back on ${c.ref_number}${c.person ? `, ${c.person}` : ""})` : ""}` });
  return { id, number };
}

/** A tool in the store does not work: it leaves the stock until it is fixed. */
export async function reportComplaint(ctx: Ctx, input: { site_id: unknown; item_id: unknown; qty: unknown; problem: unknown; photo?: string | null }): Promise<Result> {
  return await stockTx(ctx, async () => {
    const site = await siteOf(ctx, n(input.site_id));
    if (!keepsSite(ctx.who, site.id)) fail("Only the store keeper of this store, or a manager, can report a tool.");
    const item = await one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=? AND hidden=0", n(input.item_id), ctx.cid) || fail("Choose the tool from the list.");
    if (!item.is_tool) fail(`${item.name} is a material. Complaints are for tools and equipment.`);
    const q = n(input.qty);
    if (!(q > 0)) fail("Write how many are damaged.");
    const problem = s(input.problem).slice(0, 300);
    if (problem.length < 3) fail("Write what is wrong with it.");
    const bal = await balance(item.id, site.id);
    if (q > bal + 1e-9) fail(`${site.store_name} has only ${qtyFmt(Math.max(0, bal))} ${item.unit} of ${item.name}. If the tool is out, return it as damaged.`);
    const c = await openComplaint(ctx, { item_id: item.id, site_id: site.id, qty: q, problem, photo: s(input.photo) || null, source: "store" });
    await ledger(ctx, item.id, site.id, "adjust", -q, `${c.number}: damaged, out of stock until it is fixed`, { type: "complaint", id: c.id });
    // Requests that were promised this tool: say so, or the line would wait in Issue to Site with nothing to give.
    let waiting = "";
    if (await freeStock(item.id, site.id) < -1e-9) {
      const reqs = await all<any>("SELECT DISTINCT r.id, r.number FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id WHERE l.item_id=? AND r.site_id=? AND r.closed_at IS NULL AND (l.status='in_stock' OR (l.status IN ('delivered','partially_delivered') AND l.received_qty > COALESCE(l.issued_qty,0)))", item.id, site.id);
      for (const r of reqs) await log(ctx, "request", r.id, r.number, "Tool damaged in the store", { note: `${item.name} ${qtyFmt(q)} ${item.unit}: ${c.number}. The line can go out when it is fixed` });
      if (reqs.length) waiting = ` ${reqs.map((r) => r.number).join(", ")} is waiting for this tool: issue it when it is fixed, or tap Not issue.`;
    }
    return { id: c.id, notice: `${c.number}: ${item.name} is out of stock until it is fixed.${waiting}` };
  });
}

async function complaintOf(ctx: Ctx, id: number) {
  const c = await one<any>(
    "SELECT c.*, i.name item_name, i.unit, s.store_name FROM mr_tool_complaints c JOIN mr_items i ON i.id=c.item_id JOIN mr_sites s ON s.id=c.site_id WHERE c.id=? AND c.company_id=?", id, ctx.cid) || fail("Complaint not found.");
  if (!keepsSite(ctx.who, c.site_id)) fail("Only the store keeper of this store, or a manager, can handle this complaint.");
  if (c.status === "closed") fail(`${c.number} is already finished.`);
  return c;
}

/** The tool went for repair (the workshop's name is optional). */
export async function sendToRepair(ctx: Ctx, id: number, place: unknown): Promise<Result> {
  return await tx(async () => {
    const c = await complaintOf(ctx, id);
    if (c.status === "repair") fail(`${c.number} is already in repair.`);
    const where = s(place).slice(0, 200);
    await run("UPDATE mr_tool_complaints SET status='repair', repair_at=?, repair_by=?, repair_place=? WHERE id=?", now(), ctx.who.id, where || null, id);
    await log(ctx, "complaint", id, c.number, "Sent for repair", { note: `${c.item_name}${where ? ` · ${where}` : ""}` });
    return { id, notice: `${c.item_name} is in repair.` };
  });
}

/** The end of a complaint: fixed goes back into stock, "cannot be fixed" is written off. A part of the quantity leaves the rest open. */
export async function finishComplaint(ctx: Ctx, id: number, input: { result: unknown; qty?: unknown; note?: unknown }): Promise<Result> {
  return await stockTx(ctx, async () => {
    const c = await complaintOf(ctx, id);
    const result = s(input.result);
    if (!["fixed", "scrap"].includes(result)) fail("Choose: fixed, or cannot be fixed.");
    const left = Number(c.qty) - Number(c.fixed_qty) - Number(c.scrap_qty);
    const q = s(input.qty) === "" ? left : n(input.qty);
    if (!(q > 0)) fail("Write how many.");
    if (q > left + 1e-9) fail(`Only ${qtyFmt(left)} ${c.unit} are left on this complaint.`);
    const note = s(input.note).slice(0, 300);
    if (result === "scrap" && !note) fail("Write why it cannot be fixed.");
    if (result === "fixed") await ledger(ctx, c.item_id, c.site_id, "return", q, `${c.number}: fixed, back in stock`, { type: "complaint", id });
    const done = left - q <= 1e-9;
    await run(`UPDATE mr_tool_complaints SET ${result === "fixed" ? "fixed_qty=fixed_qty+?" : "scrap_qty=scrap_qty+?"}, result_note=?${done ? ", status='closed', closed_by=?, closed_at=?" : ""} WHERE id=?`,
      q, [s(c.result_note), note].filter(Boolean).join("; ") || null, ...(done ? [ctx.who.id, now()] : []), id);
    await log(ctx, "complaint", id, c.number, result === "fixed" ? "Tool fixed" : "Tool written off", { note: `${c.item_name} ${qtyFmt(q)} ${c.unit}${result === "fixed" ? ` · back in ${c.store_name}` : ""}${note ? ` · ${note}` : ""}` });
    return { id, done, notice: `${c.item_name}: ${qtyFmt(q)} ${c.unit} ${result === "fixed" ? "fixed and back in stock" : "written off"}.${done ? ` ${c.number} is finished.` : ""}` };
  });
}

/**
 * Owner/Admin removes finished tool records from the Tools lists: one (id), or every finished one of these stores.
 * Only the record goes. Stock stays as it is, a tool still out or in repair is never touched, and materials given out on
 * the same record stay (Stock → Floors counts them). photos: files the deleted records used.
 */
export async function deleteToolHistory(ctx: Ctx, what: "issue" | "complaint", pick: { id: number } | { siteIds: number[] }): Promise<Result & { photos: string[] }> {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can delete tool history.");
  return await tx(async () => {
    const one_ = "id" in pick, ids = one_ ? [pick.id] : pick.siteIds;
    if (!ids.length) fail("Nothing to delete.");
    const where = `x.company_id=? AND x.${one_ ? "id" : "site_id"} IN (${ids.map(() => "?").join(",")})`;
    const photos: string[] = [], gone: string[] = [];
    if (what === "issue") {
      const rows = await all<any>(
        `SELECT x.id, x.number, EXISTS (SELECT 1 FROM mr_issue_lines o WHERE o.issue_id=x.id AND o.is_tool=1 AND o.qty - o.returned_qty - o.lost_qty > 1e-9) still_out
         FROM mr_issues x WHERE ${where} AND EXISTS (SELECT 1 FROM mr_issue_lines t WHERE t.issue_id=x.id AND t.is_tool=1) ORDER BY x.id`, ctx.cid, ...ids);
      if (one_ && !rows.length) fail("This record is not there any more.");
      if (one_ && Number(rows[0].still_out)) fail(`${rows[0].number}: the tool is still out. Log its return first.`);
      for (const r of rows.filter((x) => !Number(x.still_out))) {
        photos.push(...(await all<any>("SELECT b.photo FROM mr_issue_returns b JOIN mr_issue_lines l ON l.id=b.line_id WHERE l.issue_id=? AND b.photo IS NOT NULL", r.id)).map((x) => String(x.photo)));
        await run("DELETE FROM mr_issue_lines WHERE issue_id=? AND is_tool=1", r.id); // its returns go with it
        if (await val("SELECT 1 FROM mr_issue_lines WHERE issue_id=? LIMIT 1", r.id)) await run("UPDATE mr_issues SET expected_return=NULL WHERE id=?", r.id);
        else {
          await run("DELETE FROM mr_issues WHERE id=?", r.id);
          await run("DELETE FROM mr_history WHERE company_id=? AND entity='issue' AND entity_id=?", ctx.cid, r.id);
        }
        gone.push(r.number);
      }
    } else {
      const rows = await all<any>(`SELECT x.id, x.number, x.status, x.photo FROM mr_tool_complaints x WHERE ${where} ORDER BY x.id`, ctx.cid, ...ids);
      if (one_ && !rows.length) fail("This complaint is not there any more.");
      if (one_ && rows[0].status !== "closed") fail(`${rows[0].number} is still open. Finish it first.`);
      for (const r of rows.filter((x) => x.status === "closed")) {
        if (r.photo) photos.push(String(r.photo));
        await run("DELETE FROM mr_tool_complaints WHERE id=?", r.id);
        await run("DELETE FROM mr_history WHERE company_id=? AND entity='complaint' AND entity_id=?", ctx.cid, r.id);
        gone.push(r.number);
      }
    }
    if (!gone.length) fail("There is nothing finished to delete.");
    await log(ctx, "settings", null, "Tools", what === "issue" ? "Tool history deleted" : "Tool complaints deleted", { note: gone.length > 20 ? `${gone.length} records: ${gone.slice(0, 20).join(", ")}…` : gone.join(", ") });
    return { photos, notice: one_ ? `${gone[0]} deleted. Stock did not change.` : `${gone.length} finished ${what === "issue" ? "record" : "complaint"}${gone.length === 1 ? "" : "s"} deleted. Stock did not change.` };
  });
}

/** For the history: "Stays", or how much stays when a part already went to the site. */
const stays = (l: any) => (Number(l.issued_qty) > 0 ? `${qtyFmt(l.issued_qty)} ${l.unit} were issued before; the other ${qtyFmt(readyQty(l))} ${l.unit} stay` : "Stays");

/**
 * Issue to Site → Not issue: lines waiting in the store (in stock or delivered) will not go to the site. A line with more
 * still to come on its LPO is not finished, so it cannot be ended here. They are kept in
 * store with the reason, the stock they held is free again, and the closing agent closes the request once nothing is left.
 */
export async function notIssue(ctx: Ctx, requestId: number, lineIds: unknown[], reason: unknown): Promise<Result> {
  const r = await tx(async () => {
    const req = await getRequest(requestId, ctx.cid) || fail("Request not found.");
    if (!keepsSite(ctx.who, req.site_id)) fail("Only the store keeper of this site, or a manager, can decide not to issue.");
    if (req.is_draft || req.closed_at || req.cancelled_at) fail("This request is not open.");
    const why = s(reason);
    if (why.length < 3) fail("Write the reason for not issuing.");
    if (why.length > 500) fail("Keep the reason under 500 characters.");
    const ids = new Set(lineIds.map((x) => n(x)).filter((x) => x > 0));
    if (!ids.size) fail("Tick at least one line.");
    const lines = (await getLines(requestId)).filter((l) => ids.has(l.id));
    if (lines.length !== ids.size) fail("A ticked line is not on this request.");
    const bad = lines.filter((l) => !CLOSE_IN_STORE.includes(l.status));
    const coming = bad.filter((l) => l.status === "partially_delivered");
    if (coming.length) fail(`Line ${coming.map((l) => l.line_no).join(", ")} still has goods to come on its LPO. Issue what arrived, or have the LPO closed first.`);
    if (bad.length) fail(`Line ${bad.map((l) => l.line_no).join(", ")} is not waiting in the store.`);
    for (const l of lines) {
      await run("UPDATE mr_request_lines SET status='kept_in_store', not_issued_reason=?, not_issued_by=?, not_issued_at=? WHERE id=?", why, ctx.who.id, now(), l.id);
      await log(ctx, "request", requestId, req.number, `Line ${l.line_no} not issued`, { note: `${l.description}: ${why}. ${stays(l)} in ${req.store_name}.` });
    }
    return { id: requestId, notice: `${lines.length} line(s) not issued; they stay in ${req.store_name}.` };
  });
  r.notice = `${r.notice || ""}${await closingAgent(ctx.cid, requestId)}`;
  return r;
}

/** GIN sign-off in the app: verified by the coordinator (site supervisor), authorised by the store admin / manager. */
export async function signGin(ctx: Ctx, ginId: number, step: "verify" | "authorise"): Promise<Result> {
  const g = await one<any>("SELECT g.*, r.number req_number FROM mr_gins g JOIN mr_requests r ON r.id=g.request_id WHERE g.id=? AND g.company_id=?", ginId, ctx.cid) || fail("GIN not found.");
  if (step === "verify") {
    if (!canManage(ctx.who)) fail("Only a coordinator (site supervisor) or the admin verifies a GIN.");
    if (g.verified_at) fail("Already verified.");
    await run("UPDATE mr_gins SET verified_by=?, verified_at=? WHERE id=?", ctx.who.id, now(), ginId);
  } else {
    if (!ctx.who.isAdmin) fail("Only the store admin / manager (Owner/Admin) authorises a GIN.");
    if (g.authorised_at) fail("Already authorised.");
    await run("UPDATE mr_gins SET authorised_by=?, authorised_at=? WHERE id=?", ctx.who.id, now(), ginId);
  }
  await log(ctx, "request", g.request_id, g.req_number, step === "verify" ? "GIN verified" : "GIN authorised", { note: g.number });
  return { id: g.request_id, notice: `${g.number} ${step === "verify" ? "verified" : "authorised"}.` };
}

/** A tool issued on a request comes back (all of the line, or a part): the same choices as returnDirect. */
export async function returnTool(ctx: Ctx, lineId: number, input: ToolBackIn): Promise<Result> {
  const r = await returnToolTx(ctx, lineId, input);
  if (r.id && r.done) r.notice = `${r.notice || ""}${await closingAgent(ctx.cid, r.id)}`;
  return r;
}
async function returnToolTx(ctx: Ctx, lineId: number, input: ToolBackIn): Promise<Result> {
  return await stockTx(ctx, async () => {
    const l = await getLine(lineId, ctx.cid) || fail("Line not found.");
    if (!keepsSite(ctx.who, l.site_id)) fail("Only the store keeper of this site, or a manager, can log a return.");
    if (l.status !== "tools_out") fail("This tool is not out.");
    const out = Number(l.issued_qty) - Number(l.back_qty);
    const { q, cond, note, photo } = toolBack(input, out, l.unit);
    const ref = { type: "request", id: l.request_id, lineId };
    let tc = "";
    if (cond === "good") await ledger(ctx, l.item_id, l.site_id, "return", q, `Tool returned on ${l.req_number}`, ref);
    if (cond === "damaged") {
      const by = await val<string>("SELECT u.name FROM mr_requests r JOIN users u ON u.id=r.requested_by WHERE r.id=?", l.request_id);
      tc = (await openComplaint(ctx, { item_id: l.item_id, site_id: l.site_id, qty: q, problem: note, photo, source: "request", ref_id: l.request_id, ref_number: l.req_number, person: by })).number;
    }
    await run("INSERT INTO mr_line_returns (line_id, qty, cond, note, photo, returned_by, returned_at) VALUES (?,?,?,?,?,?,?)", lineId, q, cond, note || null, photo, ctx.who.id, now());
    const done = out - q <= 1e-9;
    const late = today() > s(l.expected_return) ? 1 : 0;
    if (done) {
      // The line's own summary: "good", or "2 good, 1 lost (left on site)" when the parts came back differently.
      const parts = await all<any>("SELECT cond, qty, note FROM mr_line_returns WHERE line_id=? ORDER BY id", lineId);
      const text = parts.map((x) => `${parts.length > 1 ? `${qtyFmt(x.qty)} ` : ""}${x.cond}${x.note ? ` (${x.note})` : ""}`).join(", ");
      await run("UPDATE mr_request_lines SET status='returned', back_qty=issued_qty, returned_at=?, return_condition=?, return_late=? WHERE id=?", now(), text, late, lineId);
    } else await run("UPDATE mr_request_lines SET back_qty=back_qty+? WHERE id=?", q, lineId);
    await log(ctx, "request", l.request_id, l.req_number, `Line ${l.line_no} ${cond === "lost" ? "tool lost" : `tool returned${late ? " LATE" : ""}`}`,
      { note: `${qtyFmt(q)} ${l.unit} ${l.description} · ${cond} · ${backText(cond, tc)}${note ? ` · ${note}` : ""}${late ? ` · was due ${l.expected_return}` : ""}` });
    return { id: l.request_id, done, notice: `${l.description}: ${qtyFmt(q)} ${l.unit} ${cond === "lost" ? "marked lost" : cond === "good" ? "back in stock" : `back. Complaint ${tc} is open until it is fixed`}${late ? " (late)" : ""}.` };
  });
}

/**
 * Close a request. Issuing to site is optional: lines still in the store (In Stock, or Delivered and not issued) become
 * "Kept in store", and their goods stay in the store's stock, free for other requests. Tools out must come back first,
 * and anything still waiting for the stock check, approval, an LPO or a delivery keeps the request open.
 */
export async function closeRequest(ctx: Ctx, requestId: number): Promise<Result> {
  return await tx(async () => {
    const req = await getRequest(requestId, ctx.cid) || fail("Request not found.");
    if (!keepsSite(ctx.who, req.site_id)) fail("Only the store keeper or a manager can close a request.");
    if (req.is_draft) fail("A draft cannot be closed.");
    if (req.closed_at) fail("Already closed.");
    if (req.cancelled_at) fail("A cancelled request cannot be closed.");
    const lines = await getLines(requestId);
    if (!lines.length || lines.every((l) => ["rejected", "cancelled"].includes(l.status))) fail("Every line was rejected or cancelled, so there is nothing to close.");
    const open = lines.filter((l) => !FINAL_LINE.includes(l.status) && !CLOSE_IN_STORE.includes(l.status));
    if (open.length) fail(`Line ${open.map((l) => l.line_no).join(", ")} is still on its way (tools out, or waiting for stock check, approval, LPO or delivery). Lines in the store can stay there; the rest must finish first.`);
    const noLoc = lines.filter((l) => ["issued", "returned"].includes(l.status) && !s(l.issue_location));
    if (noLoc.length) fail("Every issued line must have its exact location.");
    const kept = lines.filter((l) => CLOSE_IN_STORE.includes(l.status));
    for (const l of kept) {
      await run("UPDATE mr_request_lines SET status='kept_in_store' WHERE id=?", l.id);
      await log(ctx, "request", requestId, req.number, `Line ${l.line_no} kept in store`, { note: `${l.description}: not issued to site. ${stays(l)} in ${req.store_name}` });
    }
    await run("UPDATE mr_requests SET closed_at=?, closed_by=? WHERE id=?", now(), ctx.who.id, requestId);
    await log(ctx, "request", requestId, req.number, "Closed", { note: kept.length ? `${kept.length} line(s) not issued, kept in store` : undefined });
    return { id: requestId, notice: `${req.number} closed.${kept.length ? ` ${kept.length} line(s) not issued stay in ${req.store_name}.` : ""}` };
  });
}

// =====================================================================================
// Agents (lib/agents.ts): the stock agent and the closing agent. They use the same rules as people.
// =====================================================================================
/**
 * Stock agent: checks every line still waiting for a stock check, the way the store keeper's "Check" does: what the
 * store has free is In stock (ready to issue), a part is split, the rest waits for the approval to buy (the approver is
 * emailed once, by stockCheck). A line a rule refuses stays with the store keeper. It never stops the submit.
 */
export async function stockAgent(cid: number, requestId: number): Promise<{ checked: number; left: number; summary: string }> {
  const none = { checked: 0, left: 0, summary: "" };
  if (!await agentOn(cid, "stock")) return none;
  const ctx = agentCtx(cid, "stock");
  let checked = 0;
  for (const l of (await getLines(requestId)).filter((x) => x.status === "approved_stock_check")) {
    try {
      const itemId = l.item_id ?? await matchItem(cid, l.description, l.unit, Number(l.is_tool));
      await stockCheck(ctx, l.id, { item_id: itemId ?? "", result: "auto" });
      checked++;
    } catch (e) {
      if (!(e instanceof MrError)) console.error("[stock agent]", e);
    }
  }
  if (!checked) return none;
  const after = await getLines(requestId);
  const count = (st: string) => after.filter((x) => x.status === st).length;
  const left = count("approved_stock_check");
  const parts = [
    count("in_stock") && `${count("in_stock")} in stock (ready to issue)`,
    count("pending_approval") && `${count("pending_approval")} not in stock (sent to the approver to buy)`,
    left && `${left} left for the store keeper`,
  ].filter(Boolean);
  return { checked, left, summary: `${AGENT_NAME} checked stock: ${parts.join(", ")}. ` };
}

/** Closing agent: closes the request once every line is finished (issued, returned, kept, rejected or cancelled). */
export async function closingAgent(cid: number, requestId: number): Promise<string> {
  try {
    if (!await agentOn(cid, "closing")) return "";
    const req = await getRequest(requestId, cid);
    if (!req || requestStatus(req, await getLines(requestId)) !== "ready_to_close") return "";
    await closeRequest(agentCtx(cid, "closing"), requestId);
    return ` Every line is finished, so ${AGENT_NAME} closed ${req.number}.`;
  } catch (e) {
    if (!(e instanceof MrError)) console.error("[closing agent]", e);
    return "";
  }
}

// =====================================================================================
// Stock page: items, opening stock, adjustments
// =====================================================================================
/** A page left open since the store was closed: stock put in it would show nowhere. */
const openStore = (site: any) => { if (!site.active) fail(`${site.store_name} is closed. Choose another store.`); };
const canStoreWork = (ctx: Ctx) => isManager(ctx) || isStoreKeeper(ctx.who);

/** qty: how many are in the store now (its opening stock, in site_id). Empty: the item is only put on the list. */
export async function createItem(ctx: Ctx, input: { name: unknown; unit: unknown; category?: unknown; reorder_level?: unknown; is_tool?: unknown; qty?: unknown; site_id?: unknown }): Promise<Result> {
  if (!canStoreWork(ctx)) fail("Only a store keeper or a manager can add stock items.");
  if (s(input.qty)) return await stockTx(ctx, async () => {
    const qty = n(input.qty);
    if (!(qty >= 0) || !Number.isFinite(qty)) fail("The quantity must be a number, 0 or more.");
    if (qty > 0 && !n(input.site_id)) fail("Choose the store the quantity is in.");
    const site = qty > 0 ? await siteOf(ctx, n(input.site_id)) : null;
    if (site && !keepsSite(ctx.who, site.id)) fail("Only that store's keeper or a manager can change its stock.");
    if (site) openStore(site);
    const r = await createItem(ctx, { ...input, qty: "" });
    if (!site) return r;
    const name = s(input.name), text = `${qtyFmt(qty)} ${s(input.unit)}`;
    await ledger(ctx, r.id!, site.id, "opening", qty, "Opening stock", { type: "stock", id: r.id! });
    await log(ctx, "stock", r.id!, name, "Opening stock", { note: `${site.store_name}: +${text}` });
    return { id: r.id, notice: `${r.notice} ${site.store_name} has ${text}.` };
  });
  const name = s(input.name);
  const unit = s(input.unit);
  if (!name) fail("Item name is required.");
  if (!UNITS.includes(unit)) fail("Choose a unit.");
  if (await matchItem(ctx.cid, name, unit)) fail("An item with that name and unit already exists.");
  const other = await bySiteUnit(ctx.cid, name, unit);
  if (other) fail(`${other.name} is already on the list, counted in ${other.unit} (${ruleText(other)}).`);
  const reorder = Math.max(0, n(input.reorder_level) || 0);
  const tool = ["1", "true", "tool"].includes(s(input.is_tool)) ? 1 : 0;
  const id = (await run("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?,?,?,?,?,?,?)", ctx.cid, name, unit, s(input.category), reorder, now(), tool)).id;
  await log(ctx, "stock", id, name, "Stock item created", tool ? { note: "Tool/equipment" } : {});
  return { id, notice: `${tool ? "Tool" : "Item"} “${name}” added.` };
}

/** Moves an item between Materials and Tools & equipment on the Stock page. */
export async function setItemTool(ctx: Ctx, itemId: number, tool: boolean): Promise<Result> {
  if (!canStoreWork(ctx)) fail("Only a store keeper or a manager can change stock items.");
  const item = await one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=?", itemId, ctx.cid) || fail("Item not found.");
  if (!!item.is_tool === tool) return { id: itemId, notice: "No change." };
  await tx(async () => {
    await run("UPDATE mr_items SET is_tool=? WHERE id=?", tool ? 1 : 0, itemId);
    // Request lines not given out yet follow it, so a tool cannot leave the store as a material (with no return).
    const lines = await all<any>(
      `SELECT l.id, l.request_id FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id WHERE l.item_id=? AND l.is_tool<>?
       AND r.closed_at IS NULL AND r.cancelled_at IS NULL AND l.status NOT IN ('issued','returned','tools_out','kept_in_store','rejected','cancelled')`, itemId, tool ? 1 : 0);
    for (const l of lines) await lineKind(l.id, l.request_id, tool);
    // Given out directly when it still counted as a material: it is a tool out now, and must come back.
    if (tool) for (const l of await all<any>(
      "SELECT l.id, l.issue_id, l.qty, i.number, i.expected_return, i.closed_at FROM mr_issue_lines l JOIN mr_issues i ON i.id=l.issue_id WHERE l.item_id=? AND l.is_tool=0 AND l.qty - l.returned_qty - l.lost_qty > 1e-9", itemId)) {
      // Another tool on the same issue is still out: its return date and reminders stay as they are.
      const due = s(l.expected_return) && (!l.closed_at || l.expected_return >= today()) ? l.expected_return : daysFromToday(7);
      await run("UPDATE mr_issue_lines SET is_tool=1, made_tool=1 WHERE id=?", l.id);
      if (l.closed_at || !s(l.expected_return)) await run("UPDATE mr_issues SET closed_at=NULL, overdue_stage=0, expected_return=? WHERE id=?", due, l.issue_id);
      await log(ctx, "issue", l.issue_id, l.number, "Opened again: the tool must come back", { note: `${item.name} ${qtyFmt(l.qty)} ${item.unit}: it counted as a material when it was given out · due back ${due}` });
    }
    // Moved back (a wrong tap): what only became a tool out by the move is used up again. Real tool loans stay out.
    else for (const l of await all<any>(
      "SELECT l.id, l.issue_id, l.qty, i.number FROM mr_issue_lines l JOIN mr_issues i ON i.id=l.issue_id WHERE l.item_id=? AND l.is_tool=1 AND l.made_tool=1 AND l.returned_qty=0 AND l.lost_qty=0", itemId)) {
      await run("UPDATE mr_issue_lines SET is_tool=0, made_tool=0 WHERE id=?", l.id);
      if (!await val("SELECT 1 FROM mr_issue_lines WHERE issue_id=? AND is_tool=1 AND qty - returned_qty - lost_qty > 1e-9 LIMIT 1", l.issue_id)) await run("UPDATE mr_issues SET closed_at=? WHERE id=?", now(), l.issue_id);
      await log(ctx, "issue", l.issue_id, l.number, "Counts as a material again", { note: `${item.name} ${qtyFmt(l.qty)} ${item.unit}: nothing to bring back` });
    }
  });
  await log(ctx, "stock", itemId, item.name, tool ? "Moved to Tools & equipment" : "Moved to Materials", { field: "type", old: tool ? "Material" : "Tool/equipment", new: tool ? "Tool/equipment" : "Material" });
  return { id: itemId, notice: `“${item.name}” moved to ${tool ? "Tools & equipment" : "Materials"}.` };
}

export async function updateItem(ctx: Ctx, itemId: number, input: { name?: unknown; category?: unknown; reorder_level?: unknown }): Promise<Result> {
  if (!canStoreWork(ctx)) fail("Only a store keeper or a manager can edit stock items.");
  const item = await one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=?", itemId, ctx.cid) || fail("Item not found.");
  const name = s(input.name) || item.name;
  const reorder = s(input.reorder_level) === "" ? item.reorder_level : n(input.reorder_level);
  if (!(reorder >= 0)) fail("Reorder level cannot be negative.");
  return await stockTx(ctx, async () => {
  touchedStore.getStore()?.set(itemId, `Reorder level set to ${qtyFmt(reorder)}`);
  await run("UPDATE mr_items SET name=?, category=?, reorder_level=? WHERE id=?", name, s(input.category ?? item.category), reorder, itemId);
  if (Number(reorder) !== Number(item.reorder_level)) await log(ctx, "stock", itemId, name, "Reorder level changed", { field: "reorder_level", old: item.reorder_level, new: reorder });
  return { id: itemId, notice: "Item saved." };
  });
}

export async function stockMove(ctx: Ctx, input: { item_id: unknown; site_id: unknown; kind: unknown; qty: unknown; reason: unknown; /** The unit the person saw. */ unit?: unknown }): Promise<Result> {
  return await stockTx(ctx, async () => {
    const item = await one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=?", n(input.item_id), ctx.cid) || fail("Item not found.");
    const site = await siteOf(ctx, n(input.site_id));
    if (!keepsSite(ctx.who, site.id)) fail("Only that store's keeper or a manager can change its stock.");
    openStore(site);
    const mode = s(input.kind);
    const kind = mode === "opening" ? "opening" : "adjust";
    let qty = n(input.qty);
    let reason = s(input.reason);
    if (!reason) fail("A reason is required (count, damage, found…).");
    const bal = await balance(item.id, site.id);
    if (mode === "count") {
      // The store keeper types what is physically there; the ledger records the difference, so history stays complete.
      if (Number.isNaN(qty) || String(input.qty ?? "").trim() === "") fail("Enter the quantity you counted (0 or more).");
      if (qty < 0) fail("A counted quantity cannot be below 0.");
      const target = qty = inStockUnit(item, qty, input.unit);
      qty = Math.round((target - bal) * 1e6) / 1e6;
      if (Math.abs(qty) < 1e-9) fail(`${site.store_name} already holds ${qtyFmt(bal)} ${item.unit} of ${item.name}. Nothing to change.`);
      reason = `Counted ${qtyFmt(target)} (was ${qtyFmt(bal)}) — ${reason}`;
    } else {
      if (!qty || Number.isNaN(qty)) fail("Enter a quantity (not 0).");
      qty = inStockUnit(item, qty, input.unit);
      if (qty < 0 && Math.abs(bal + qty) <= 1e-4) qty = -bal; // all of it, but for a rounding
      if (kind === "opening" && qty < 0) fail("Opening stock must be above 0.");
    }
    if (bal + qty < -1e-9) fail(`This would take ${site.store_name} below 0 (it holds ${qtyFmt(bal)} ${item.unit}).`);
    await ledger(ctx, item.id, site.id, kind, qty, reason, { type: "stock", id: item.id });
    await log(ctx, "stock", item.id, item.name, mode === "count" ? "Stock count set" : kind === "opening" ? "Opening stock" : "Stock adjusted", { note: `${site.store_name}: ${qty > 0 ? "+" : ""}${qtyFmt(qty)} ${item.unit} — ${reason}` });
    return { id: item.id, notice: `${site.store_name}: ${item.name} ${qty > 0 ? "+" : ""}${qtyFmt(qty)} ${item.unit}.` };
  });
}

export type StockJob = "in" | "move" | "count";
export type StockLineIn = { item_id: unknown; qty: unknown; /** The item's own unit, or its second one (wheelbarrow). */ unit?: unknown; new_name?: unknown; new_unit?: unknown; new_tool?: unknown };
/**
 * The store's big buttons on the Stock page, several items at once: goods in (also items new to the list), a move to another
 * store, or a count. All of it is saved, or nothing. (Goods out is directIssue.)
 */
export async function stockJob(ctx: Ctx, job: StockJob, input: { site_id: unknown; to_site_id?: unknown; note?: unknown; lines: StockLineIn[] }): Promise<Result> {
  return await stockTx(ctx, async () => {
    const site = await siteOf(ctx, n(input.site_id));
    if (!keepsSite(ctx.who, site.id)) fail("Only that store's keeper or a manager can change its stock.");
    openStore(site);
    const note = s(input.note).slice(0, 200);
    let to: any = null;
    if (job === "move") {
      if (!n(input.to_site_id)) fail("Choose the store it goes to.");
      to = await siteOf(ctx, n(input.to_site_id));
      if (to.id === site.id || !to.active) fail("Choose a different store.");
    }
    const want = new Map<number, { q: number; unit: unknown }[]>();
    for (const l of input.lines || []) {
      let id = n(l.item_id);
      const name = s(l.new_name).slice(0, 191), typed = s(l.qty), q = n(l.qty);
      let newUnit = "";
      if (!id && !name) { if (!typed) continue; fail("Choose the item for every line."); }
      if (!typed || Number.isNaN(q) || (job === "count" ? q < 0 : !(q > 0))) fail(job === "count" ? "Write the number you counted for every item (0 or more)." : "Write how many for every item.");
      if (!id) {
        if (job !== "in") fail("Pick the item from the list.");
        const unit = s(l.new_unit);
        if (!UNITS.includes(unit)) fail(`Choose a unit for ${name}.`);
        // "Black sand" in wheelbarrows, when it is on the list in m³: that one, not a second one.
        const other = await bySiteUnit(ctx.cid, name, unit);
        id = other?.id ?? await matchItem(ctx.cid, name, unit) ?? (await createItem(ctx, { name, unit, is_tool: l.new_tool })).id!;
        if (other) newUnit = unit;
      }
      if (job === "count" && want.has(id)) fail("The same item is on the list twice. Count it once.");
      want.set(id, [...(want.get(id) || []), { q, unit: n(l.item_id) ? l.unit : newUnit }]);
    }
    if (!want.size) fail("Add at least one item.");
    const saved: string[] = [];
    let same = 0;
    for (const [id, typed] of want) {
      const item = await one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=? AND hidden=0", id, ctx.cid) || fail("An item is no longer on the stock list.");
      const ref = { type: "stock", id };
      const typedQty = typed.reduce((t, x) => t + inStockUnit(item, x.q, x.unit), 0);
      const q = job === "in" ? typedQty : snap(item, typedQty, job === "move" ? await freeStock(id, site.id) : await balance(id, site.id), job === "move" && typed.some((x) => s(x.unit) !== item.alt_unit));
      const text = `${item.name} ${qtyBoth(item, q)}`;
      if (job === "in") {
        await ledger(ctx, id, site.id, "adjust", q, `Goods in${note ? `: ${note}` : ""}`, ref);
        await log(ctx, "stock", id, item.name, "Goods in", { note: `${site.store_name}: +${qtyBoth(item, q)}${note ? ` — ${note}` : ""}` });
      } else if (job === "move") {
        const free = await freeStock(id, site.id);
        if (q > free + 1e-9) fail(`${item.name}: only ${qtyBoth(item, Math.max(0, free))} free in ${site.store_name} (the rest is kept for open requests).`);
        await ledger(ctx, id, site.id, "adjust", -q, `Moved to ${to.store_name}${note ? `: ${note}` : ""}`, ref);
        await ledger(ctx, id, to.id, "adjust", q, `Moved from ${site.store_name}${note ? `: ${note}` : ""}`, ref);
        await log(ctx, "stock", id, item.name, "Moved to another store", { note: `${qtyBoth(item, q)}: ${site.store_name} → ${to.store_name}${note ? ` — ${note}` : ""}` });
      } else {
        const bal = await balance(id, site.id), diff = Math.round((q - bal) * 1e6) / 1e6;
        if (Math.abs(diff) < 1e-9) { same++; continue; }
        await ledger(ctx, id, site.id, "adjust", diff, `Counted ${qtyFmt(q)} (was ${qtyFmt(bal)})${note ? ` — ${note}` : ""}`, ref);
        await log(ctx, "stock", id, item.name, "Stock count set", { note: `${site.store_name}: ${qtyFmt(bal)} → ${qtyBoth(item, q)}${note ? ` — ${note}` : ""}` });
      }
      saved.push(text);
    }
    const list = `${saved.slice(0, 3).join(", ")}${saved.length > 3 ? ` and ${saved.length - 3} more` : ""}`;
    const right = same ? ` ${same} ${same === 1 ? "item was" : "items were"} already right.` : "";
    return { notice: job === "in" ? `Added to ${site.store_name}: ${list}.` : job === "move" ? `Moved to ${to.store_name}: ${list}.` : saved.length ? `Count saved in ${site.store_name}: ${list}.${right}` : `Nothing to change:${right}` };
  });
}

/**
 * Bought in one unit, given out in another: 1 m³ = 15 wheelbarrows. Stock, requests and LPOs are in the big unit (as the
 * supplier delivers it); the store may type either one. An item kept in the small unit until now is changed over: its
 * stock and its past movements are divided, so nothing is lost. per empty: back to one unit.
 */
export async function setSiteUnit(ctx: Ctx, itemId: number, input: { big?: unknown; small?: unknown; per?: unknown }): Promise<Result> {
  if (!canStoreWork(ctx)) fail("Only a store keeper or a manager can change stock items.");
  return await stockTx(ctx, async () => {
    const item = await one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=? AND hidden=0", itemId, ctx.cid) || fail("Choose the item.");
    const old = ruleText(item);
    if (!s(input.per) && !s(input.small)) {
      if (!old) return { id: itemId, notice: "No change." };
      await keepOldRule(item);
      await run("UPDATE mr_items SET alt_unit=NULL, alt_per=NULL WHERE id=?", itemId);
      await log(ctx, "stock", itemId, item.name, "Second unit removed", { field: "alt_unit", old, new: "" });
      return { id: itemId, notice: `${item.name} is counted in ${item.unit} only.` };
    }
    if (item.is_tool) fail("Tools are counted in pieces. This is for materials such as sand.");
    const big = s(input.big), small = s(input.small), per = n(input.per);
    if (!UNITS.includes(big) || !UNITS.includes(small)) fail("Choose both units.");
    if (big === small) fail("Choose two different units.");
    if (!(per > 0) || per > 100000) fail(`Write how many ${unitText(small, 2)} make 1 ${big}.`);
    if (item.unit !== big && item.unit !== small) fail(`${item.name} is counted in ${item.unit} now, so one of the two units must be ${item.unit}.`);
    const next = { unit: big, alt_unit: small, alt_per: per }, rule = ruleText(next);
    if (item.unit === big && rule === old) return { id: itemId, notice: "No change." };
    // Anything still open in the small unit would come in as a second item: finish it first.
    const busy = await val(`SELECT 1 FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id WHERE r.company_id=? AND (${item.unit === small ? "l.item_id=? OR " : ""}(lower(trim(l.description))=lower(trim(?)) AND l.unit=?))
        AND r.closed_at IS NULL AND r.cancelled_at IS NULL AND l.status NOT IN ('issued','returned','kept_in_store','rejected','cancelled') LIMIT 1`, ...[ctx.cid, ...(item.unit === small ? [itemId] : []), item.name, small])
      || await val(`SELECT 1 FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id WHERE p.company_id=? AND (${item.unit === small ? "pl.item_id=? OR " : ""}(pl.request_line_id IS NULL AND lower(trim(pl.description))=lower(trim(?)) AND pl.unit=?))
        AND p.status NOT IN ('cancelled','closed','rejected') AND pl.received_qty < pl.qty - 1e-9 LIMIT 1`, ...[ctx.cid, ...(item.unit === small ? [itemId] : []), item.name, small]);
    if (busy) fail(`${item.name} is on an open request or LPO in ${unitText(small, 2)}. Finish that first, then ${item.unit === small ? "change the unit" : "set this"}.`);
    let again = "";
    if (item.unit === small) {
      const twin = await matchItem(ctx.cid, item.name, big);
      if (twin) fail(`There is already an item “${item.name}” counted in ${big}. Set the wheelbarrows on that one, and count this one to 0.`.replace("wheelbarrows", unitText(small, 2)));
      for (const t of ["mr_issue_lines", "mr_gin_lines"]) await run(`UPDATE ${t} SET alt_unit=NULL, alt_per=NULL WHERE item_id=?`, itemId); // a rule of the old unit means nothing now
      await run("UPDATE mr_stock_ledger SET qty=qty/? WHERE item_id=?", per, itemId);
      await run("UPDATE mr_issue_lines SET qty=qty/?, returned_qty=returned_qty/?, lost_qty=lost_qty/? WHERE item_id=?", per, per, per, itemId);
      await run("UPDATE mr_items SET unit=?, reorder_level=reorder_level/? WHERE id=?", big, per, itemId);
    } else if (hasAlt(item) && item.alt_unit === small) {
      // The number is corrected. The stock in the big unit stays; when it was worked out with the old number, only a new count makes it right.
      await keepOldRule(item);
      if (await val("SELECT 1 FROM mr_history WHERE company_id=? AND entity='stock' AND entity_id=? AND action=? LIMIT 1", ctx.cid, itemId, `Now kept in ${big}`))
        again = ` The stock stays ${qtyFmt(Number(await val("SELECT COALESCE(SUM(qty),0) FROM mr_stock_ledger WHERE item_id=?", itemId)))} ${big}: count ${item.name} again if it was worked out with the old number.`;
    } else await keepOldRule(item);
    await run("UPDATE mr_items SET alt_unit=?, alt_per=? WHERE id=?", small, per, itemId);
    await log(ctx, "stock", itemId, item.name, item.unit === small ? `Now kept in ${big}` : "Second unit set", { field: "alt_unit", old: old || item.unit, new: rule });
    return { id: itemId, notice: `${item.name}: ${rule}.${again}${item.unit === small ? ` The stock is now shown in ${big}; the amount is the same.` : ""}` };
  });
}

/** What went out before keeps the number it was given out with, so 30 wheelbarrows stay 30 in the history. */
async function keepOldRule(item: any) {
  if (!hasAlt(item)) return;
  for (const t of ["mr_issue_lines", "mr_gin_lines"]) await run(`UPDATE ${t} SET alt_unit=?, alt_per=? WHERE item_id=? AND alt_per IS NULL`, item.alt_unit, item.alt_per, item.id);
}

export async function deleteItem(ctx: Ctx, itemId: number): Promise<Result> {
  return await tx(async () => {
    if (!isManager(ctx)) fail("Deleting an item needs a manager.");
    const item = await one<any>("SELECT * FROM mr_items WHERE id=? AND company_id=?", itemId, ctx.cid) || fail("Item not found.");
    const inStock = Number(await val("SELECT COUNT(*) FROM (SELECT site_id, SUM(qty) q FROM mr_stock_ledger WHERE item_id=? GROUP BY site_id HAVING q > 1e-9) t", itemId)) > 0;
    if (inStock) fail("This item is still in stock somewhere. Adjust it to 0 first.");
    const onOpen = Number(await val(
      `SELECT COUNT(*) FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
       WHERE l.item_id=? AND r.closed_at IS NULL AND l.status NOT IN ('issued','returned','rejected','cancelled')`, itemId)) > 0;
    const onPo = await val("SELECT 1 FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id WHERE pl.item_id=? AND p.status NOT IN ('cancelled','closed') AND pl.received_qty < pl.qty - 1e-9 LIMIT 1", itemId);
    if (onOpen || onPo) fail("This item is on an open request or an open PO.");
    // A tool that is out or in repair has 0 in stock, but it comes back.
    if (await val("SELECT 1 FROM mr_issue_lines WHERE item_id=? AND is_tool=1 AND qty - returned_qty - lost_qty > 1e-9 LIMIT 1", itemId)) fail("This tool is still out. Log its return first.");
    if (await val("SELECT 1 FROM mr_tool_complaints WHERE item_id=? AND status<>'closed' LIMIT 1", itemId)) fail("This tool has an open complaint. Finish the complaint first.");
    const historyRows = Number(await val("SELECT COUNT(*) FROM mr_stock_ledger WHERE item_id=?", itemId)) + Number(await val("SELECT COUNT(*) FROM mr_request_lines WHERE item_id=?", itemId))
      + Number(await val("SELECT COUNT(*) FROM mr_po_lines WHERE item_id=?", itemId))
      + Number(await val("SELECT COUNT(*) FROM mr_issue_lines WHERE item_id=?", itemId)) + Number(await val("SELECT COUNT(*) FROM mr_tool_complaints WHERE item_id=?", itemId));
    if (historyRows > 0) {
      await run("UPDATE mr_items SET hidden=1 WHERE id=?", itemId);
      await log(ctx, "stock", itemId, item.name, "Stock item hidden", { note: "It has history, so it is hidden instead of deleted" });
      return { notice: `“${item.name}” has history, so it was hidden instead of deleted.` };
    }
    await run("DELETE FROM mr_items WHERE id=?", itemId);
    await log(ctx, "stock", itemId, item.name, "Stock item deleted");
    return { notice: `“${item.name}” deleted.` };
  });
}

// =====================================================================================
// Suppliers
// =====================================================================================
export async function supplierOptions(cid: number) {
  const mine = await all<any>("SELECT id, name, phone, email, contact_person FROM co_suppliers WHERE company_id=? AND active=1 ORDER BY name", cid);
  const seen = new Set(mine.map((x) => x.name.trim().toLowerCase()));
  const others = await all<any>(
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
export async function supplierIntoCompany(ctx: Ctx, supplierId: number): Promise<number> {
  const sup = await one<any>("SELECT * FROM co_suppliers WHERE id=?", supplierId) || fail("Supplier not found.");
  if (sup.company_id === ctx.cid) return sup.id;
  const existing = await val<number>("SELECT id FROM co_suppliers WHERE company_id=? AND lower(trim(name))=lower(trim(?))", ctx.cid, sup.name);
  if (existing) return existing;
  const id = (await run(
    "INSERT INTO co_suppliers (company_id, name, phone, email, address, trn, contact_person, trade_licence, categories, bank_account, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ctx.cid, sup.name, sup.phone, sup.email, sup.address, sup.trn, sup.contact_person, sup.trade_licence, sup.categories, sup.bank_account, now(),
  )).id;
  await log(ctx, "settings", null, sup.name, "Supplier copied from another company");
  return id;
}

export async function createSupplier(ctx: Ctx, input: { name: unknown; phone?: unknown; email?: unknown; address?: unknown; trn?: unknown; contact_person?: unknown }): Promise<number> {
  if (!poCanEdit(ctx.who)) fail("You cannot add suppliers.");
  const name = s(input.name);
  if (!name) fail("Supplier name is required.");
  const existing = await val<number>("SELECT id FROM co_suppliers WHERE company_id=? AND lower(trim(name))=lower(trim(?))", ctx.cid, name);
  if (existing) return existing;
  return (await run(
    "INSERT INTO co_suppliers (company_id, name, phone, email, address, trn, contact_person, created_at) VALUES (?,?,?,?,?,?,?,?)",
    ctx.cid, name, s(input.phone), s(input.email), s(input.address), s(input.trn), s(input.contact_person), now(),
  )).id;
}

const SUPPLIER_FIELDS = { name: "Name", contact_person: "Contact person", phone: "Phone", email: "Email", address: "Address", trn: "TRN", trade_licence: "Trade licence no.", categories: "Items / categories supplied", bank_account: "Bank account" } as const;
type SupplierIn = Partial<Record<keyof typeof SUPPLIER_FIELDS, unknown>>;

/** Save a supplier's master record (add when id is null). Every change is kept in the supplier's history. */
export async function saveSupplier(ctx: Ctx, id: number | null, input: SupplierIn): Promise<Result> {
  if (!poCanEdit(ctx.who) && !canSettings(ctx.who)) fail("You cannot change suppliers.");
  return await tx(async () => {
    const v = Object.fromEntries(Object.keys(SUPPLIER_FIELDS).map((k) => [k, s((input as any)[k])])) as Record<keyof typeof SUPPLIER_FIELDS, string>;
    if (!v.name) fail("Supplier name is required.");
    const keepBank = (input as any).bank_account == null; // the form only has the box for people allowed to see it
    if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) fail("That email address does not look right.");
    const clash = await val<number>("SELECT id FROM co_suppliers WHERE company_id=? AND lower(trim(name))=lower(trim(?)) AND id<>?", ctx.cid, v.name, id ?? 0);
    if (clash) fail(`A supplier called “${v.name}” already exists.`);
    if (id === null) {
      const newId = (await run(
        "INSERT INTO co_suppliers (company_id, name, contact_person, phone, email, address, trn, trade_licence, categories, bank_account, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        ctx.cid, v.name, v.contact_person, v.phone, v.email, v.address, v.trn, v.trade_licence, v.categories, v.bank_account || null, now(),
      )).id;
      await log(ctx, "supplier", newId, v.name, "Supplier added");
      return { id: newId, notice: `${v.name} added.` };
    }
    const old = await one<any>("SELECT * FROM co_suppliers WHERE id=? AND company_id=?", id, ctx.cid) || fail("Supplier not found.");
    if (keepBank) v.bank_account = String(old.bank_account ?? "");
    let changed = 0;
    for (const k of Object.keys(SUPPLIER_FIELDS) as (keyof typeof SUPPLIER_FIELDS)[]) {
      if (String(old[k] ?? "") === v[k]) continue;
      changed++;
      if (k === "bank_account") { await log(ctx, "supplier", id, v.name, "Bank account changed"); continue; } // never put bank details in the history
      await log(ctx, "supplier", id, v.name, `${SUPPLIER_FIELDS[k]} changed`, { field: k, old: old[k] ?? "", new: v[k] });
    }
    if (!changed) return { id, notice: "Nothing changed." };
    await run("UPDATE co_suppliers SET name=?, contact_person=?, phone=?, email=?, address=?, trn=?, trade_licence=?, categories=?, bank_account=? WHERE id=?",
      v.name, v.contact_person, v.phone, v.email, v.address, v.trn, v.trade_licence, v.categories, v.bank_account || null, id);
    return { id, notice: "Supplier saved." };
  });
}

export async function setSupplierActive(ctx: Ctx, id: number, active: boolean): Promise<Result> {
  if (!poCanEdit(ctx.who) && !canSettings(ctx.who)) fail("You cannot change suppliers.");
  const sup = await one<any>("SELECT * FROM co_suppliers WHERE id=? AND company_id=?", id, ctx.cid) || fail("Supplier not found.");
  await run("UPDATE co_suppliers SET active=? WHERE id=?", active ? 1 : 0, id);
  await log(ctx, "supplier", id, sup.name, active ? "Supplier made active" : "Supplier made inactive");
  return { id, notice: active ? `${sup.name} is active again.` : `${sup.name} is inactive: it is no longer offered on new POs.` };
}

// =====================================================================================
// Settings
// =====================================================================================
function needSettings(ctx: Ctx) {
  if (!canSettings(ctx.who)) fail("Only Owner/Admin or people with Settings access can change settings.");
}

export async function addRole(ctx: Ctx, userId: unknown, role: unknown, siteId?: unknown): Promise<Result> {
  needSettings(ctx);
  const r = s(role);
  if (!ROLES[r]) fail("Unknown role.");
  const u = await one<any>("SELECT * FROM users WHERE id=? AND active=1", n(userId)) || fail("Choose a person.");
  let site: number | null = null;
  if (r === "store_keeper" && s(siteId)) site = (await siteOf(ctx, n(siteId))).id;
  const dup = await val("SELECT id FROM mr_roles WHERE company_id=? AND user_id=? AND role=? AND site_id <=> ?", ctx.cid, u.id, r, site);
  if (dup) fail(`${u.name} already has that role.`);
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", ctx.cid, u.id, r, site, now());
  // Tick the pages this role works on (Owner/Admin can untick them on the Users page).
  const added: string[] = [];
  for (const p of ROLE_PAGES[r] ?? []) if ((await run("INSERT IGNORE INTO user_pages (user_id, page) VALUES (?,?)", u.id, p)).changes) added.push(p);
  await log(ctx, "settings", null, "Roles", "Role given", { note: `${u.name}: ${ROLES[r]}${site ? ` (${(await one<any>("SELECT store_name FROM mr_sites WHERE id=?", site))?.store_name})` : r === "store_keeper" ? " (all stores)" : ""}` });
  return { notice: `${u.name} is now ${ROLES[r]}.${added.length && !u.is_admin ? ` Pages ticked for them: ${added.map((p) => PAGES[p]).join(", ")}.` : ""}` };
}

/** Users page: the pages a (non-admin) user may open. "My Requests" is always there. */
export async function setUserPages(ctx: Ctx, userId: number, pages: string[]): Promise<Result> {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can change page access.");
  const u = await one<any>("SELECT * FROM users WHERE id=? AND deleted_at IS NULL", userId) || fail("User not found.");
  if (u.is_admin) fail(`${u.name} is Owner/Admin and opens every page.`);
  const want = [...new Set(pages.filter((p) => PAGES[p]))];
  const had = (await all<any>("SELECT page FROM user_pages WHERE user_id=?", userId)).map((p) => p.page as string);
  return await tx(async () => {
    await run("DELETE FROM user_pages WHERE user_id=?", userId);
    for (const p of want) await run("INSERT INTO user_pages (user_id, page) VALUES (?,?)", userId, p);
    const on = want.filter((p) => !had.includes(p)).map((p) => PAGES[p]);
    const off = had.filter((p) => !want.includes(p)).map((p) => PAGES[p] ?? p);
    if (on.length || off.length) await log(ctx, "settings", null, "Users", "Page access changed", { note: `${u.name}: ${[on.length ? `+ ${on.join(", ")}` : "", off.length ? `− ${off.join(", ")}` : ""].filter(Boolean).join(" · ")}` });
    return { notice: on.length || off.length ? `Page access saved for ${u.name}.` : "No change." };
  });
}

export async function removeRole(ctx: Ctx, roleId: number): Promise<Result> {
  needSettings(ctx);
  const row = await one<any>("SELECT r.*, u.name FROM mr_roles r JOIN users u ON u.id=r.user_id WHERE r.id=? AND r.company_id=?", roleId, ctx.cid) || fail("Role not found.");
  const removed: string[] = [];
  await tx(async () => {
    await run("DELETE FROM mr_roles WHERE id=?", roleId);
    // The pages this role ticked go too, unless a role they still have (in any company) needs them.
    const left = (await all<any>("SELECT DISTINCT role FROM mr_roles WHERE user_id=?", row.user_id)).map((r) => String(r.role));
    const keep = new Set(left.flatMap((r) => ROLE_PAGES[r] ?? []));
    for (const p of ROLE_PAGES[row.role] ?? []) {
      if (!keep.has(p) && (await run("DELETE FROM user_pages WHERE user_id=? AND page=?", row.user_id, p)).changes) removed.push(p);
    }
  });
  await log(ctx, "settings", null, "Roles", "Role removed", { note: `${row.name}: ${ROLES[row.role]}` });
  return { notice: `Removed ${ROLES[row.role]} from ${row.name}.${removed.length ? ` Pages unticked: ${removed.map((p) => PAGES[p]).join(", ")}.` : ""}` };
}

export async function saveSettings(ctx: Ctx, values: Record<string, unknown>): Promise<Result> {
  needSettings(ctx);
  const allowed = ["stale_days", "vat_rate", "tool_approval_threshold", "allow_self_approve", "report_to", "new_request_cc", "accounts_emails", "signer_title", "default_contact", "lpo_letterhead", "lpo_signature", "lpo_stamp", "auto_enabled", ...AUTO_SETTINGS.map((a) => a.key), ...AGENT_SETTINGS];
  await tx(async () => {
    for (const [k, v] of Object.entries(values)) {
      if (!allowed.includes(k)) continue;
      let value = s(v);
      if (k === "stale_days" && !(n(value) >= 1)) fail("Stale days must be 1 or more.");
      if (k === "vat_rate" && !(n(value) >= 0 && n(value) <= 100)) fail("VAT rate must be between 0 and 100.");
      if (k === "tool_approval_threshold") {
        if (value === "") value = "0";
        if (!(n(value) >= 0)) fail("The tool/equipment limit must be 0 (off) or an AED amount.");
      }
      if (k === "allow_self_approve" || k === "auto_enabled" || AGENT_SETTINGS.includes(k)) value = value === "1" ? "1" : "0";
      if (k.startsWith("auto_") && k !== "auto_enabled") {
        const label = AUTO_SETTINGS.find((a) => a.key === k)!.label;
        if (!(value !== "" && Number.isInteger(n(value)) && n(value) >= 0)) fail(`${label}: enter a whole number, 0 or more.`);
        value = String(n(value));
      }
      if (k === "report_to" || k === "new_request_cc" || k === "accounts_emails") {
        const bad = value.split(",").map((x) => x.trim()).filter(Boolean).filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
        if (bad.length) fail(`Not an email address: ${bad.join(", ")}`);
      }
      const old = await setting(ctx.cid, k);
      if (old === value) continue;
      await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)", ctx.cid, k, value);
      await log(ctx, "settings", null, "Settings", "Setting changed", { field: k, old, new: value });
    }
  });
  return { notice: "Settings saved." };
}

export async function saveSite(ctx: Ctx, id: number | null, input: { code: unknown; name: unknown; kind: unknown; store_name: unknown; project_ref?: unknown; active?: unknown; lat?: unknown; lng?: unknown; radius_m?: unknown }): Promise<Result> {
  needSettings(ctx);
  const code = s(input.code).toUpperCase();
  const name = s(input.name);
  if (!/^[A-Z0-9]{2,6}$/.test(code)) fail("Code must be 2–6 letters or digits (used in the MRF number).");
  if (!name) fail("Name is required.");
  const kind = ["project", "building", "yard"].includes(s(input.kind)) ? s(input.kind) : "project";
  const store = s(input.store_name) || `${name} Store`;
  const active = s(input.active) === "0" ? 0 : 1;
  const dup = await val("SELECT id FROM mr_sites WHERE company_id=? AND code=? AND id<>?", ctx.cid, code, id || 0);
  if (dup) fail(`Code ${code} is already used in this company.`);
  // Map pin: no longer shown in the app (location is typed text only). Not given = keep what the site has.
  const keepPin = id != null && input.lat === undefined && input.lng === undefined && input.radius_m === undefined;
  const oldPin = keepPin ? await siteOf(ctx, id!) : null;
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
    const old = await siteOf(ctx, id);
    await run("UPDATE mr_sites SET code=?, name=?, kind=?, store_name=?, project_ref=?, active=?, lat=?, lng=?, radius_m=? WHERE id=?", code, name, kind, store, s(input.project_ref), active, lat, lng, radius, id);
    if (old.lat !== lat || old.lng !== lng || Number(old.radius_m) !== radius)
      await log(ctx, "settings", id, name, "Site map location changed", { old: old.lat != null ? `${old.lat}, ${old.lng} (${old.radius_m} m)` : "none", new: lat != null ? `${lat}, ${lng} (${radius} m)` : "none" });
    return { id, notice: `${name} saved.` };
  }
  const newId = (await run("INSERT INTO mr_sites (company_id, code, name, kind, store_name, project_ref, active, lat, lng, radius_m) VALUES (?,?,?,?,?,?,?,?,?,?)", ctx.cid, code, name, kind, store, s(input.project_ref), active, lat, lng, radius)).id;
  return { id: newId, notice: `${name} added.` };
}

export async function addZone(ctx: Ctx, siteId: unknown, name: unknown): Promise<Result> {
  needSettings(ctx);
  const site = await siteOf(ctx, n(siteId));
  if (!s(name)) fail("Zone name is required.");
  await run("INSERT INTO mr_zones (site_id, name) VALUES (?,?)", site.id, s(name));
  return { notice: "Zone added." };
}
export async function removeZone(ctx: Ctx, zoneId: number): Promise<Result> {
  needSettings(ctx);
  const z = await one<any>("SELECT z.id FROM mr_zones z JOIN mr_sites s ON s.id=z.site_id WHERE z.id=? AND s.company_id=?", zoneId, ctx.cid) || fail("Zone not found.");
  await run("DELETE FROM mr_zones WHERE id=?", z.id);
  return { notice: "Zone removed." };
}

// ---------- floors (Stock → Floors) ----------
async function floorOf(ctx: Ctx, id: number): Promise<Floor> {
  return await one<Floor>("SELECT f.* FROM mr_floors f JOIN mr_sites s ON s.id=f.site_id WHERE f.id=? AND s.company_id=?", id, ctx.cid) || fail("Floor not found.");
}
/** A new floor goes on top; ↑ ↓ put it in its place. */
export async function addFloor(ctx: Ctx, siteId: unknown, nameIn: unknown): Promise<Result> {
  needSettings(ctx);
  const site = await siteOf(ctx, n(siteId));
  const name = s(nameIn).slice(0, 80);
  if (!name) fail("Write the name of the floor.");
  return await tx(async () => {
    const floors = await floorsOf(site.id, true);
    const same = floors.find((f) => f.name.toLowerCase() === name.toLowerCase());
    if (same?.active) fail(`${site.name} already has ${same.name}.`);
    if (same) await run("UPDATE mr_floors SET active=1 WHERE id=?", same.id);
    else await run("INSERT INTO mr_floors (site_id, name, pos) VALUES (?,?,?)", site.id, name, Math.max(-1, ...floors.map((f) => f.pos)) + 1);
    await log(ctx, "settings", null, "Floors", "Floor added", { note: `${site.name}: ${name}` });
    return { notice: `${name} added.` };
  });
}
export async function moveFloor(ctx: Ctx, id: number, up: boolean): Promise<Result> {
  needSettings(ctx);
  return await tx(async () => {
    const f = await floorOf(ctx, id);
    const list = (await floorsOf(f.site_id, true)).map((x) => x.id), shown = new Set((await floorsOf(f.site_id)).map((x) => x.id));
    const i = list.indexOf(id);
    let j = i + (up ? 1 : -1);
    while (j >= 0 && j < list.length && !shown.has(list[j])) j += up ? 1 : -1; // past the ones that are switched off
    if (j < 0 || j >= list.length) return { notice: "No change." };
    list.splice(i, 1); list.splice(j, 0, id);
    for (const [pos, x] of list.entries()) await run("UPDATE mr_floors SET pos=? WHERE id=?", pos, x);
    return { notice: `${f.name} moved ${up ? "up" : "down"}.` };
  });
}
export async function removeFloor(ctx: Ctx, id: number): Promise<Result> {
  needSettings(ctx);
  return await tx(async () => {
    const f = await floorOf(ctx, id);
    const used = await val("SELECT 1 FROM mr_issues WHERE floor_id=? LIMIT 1", id) || await val("SELECT 1 FROM mr_gins WHERE floor_id=? LIMIT 1", id);
    if (used) await run("UPDATE mr_floors SET active=0 WHERE id=?", id);
    else await run("DELETE FROM mr_floors WHERE id=?", id);
    await log(ctx, "settings", null, "Floors", "Floor removed", { note: f.name });
    return { notice: used ? `${f.name} is no longer offered. What went there stays in the history.` : `${f.name} removed.` };
  });
}
/** Put on the wrong floor: what went out (an issue or a GIN) is moved to the right one. The stock does not change. */
export async function setFloor(ctx: Ctx, source: "issue" | "gin", id: number, floorId: unknown): Promise<Result> {
  return await tx(async () => {
    const table = source === "issue" ? "mr_issues" : "mr_gins";
    const x = await one<any>(`SELECT id, number, site_id, floor_id, location${source === "gin" ? ", request_id" : ""} FROM ${table} WHERE id=? AND company_id=?`, id, ctx.cid) || fail("Not found.");
    if (!keepsSite(ctx.who, x.site_id)) fail("Only the store keeper of this store, or a manager, can change the floor.");
    const floors = await floorsOf(x.site_id, true), old = floors.find((f) => f.id === x.floor_id) || null;
    const next = s(floorId) === "other" ? null : floors.find((f) => f.id === n(floorId) && f.active) || fail("Choose the floor.");
    if ((next?.id ?? null) === (x.floor_id ?? null)) return { id, notice: "No change." };
    // The room stays; the old floor's name goes ("1st floor · Room 5" → "2nd floor · Room 5").
    const was = s(x.location);
    const at = old ? was.toLowerCase().indexOf(old.name.toLowerCase()) : -1;
    let area = at < 0 ? was : [was.slice(0, at), was.slice(at + old!.name.length)].map((t) => t.replace(/^[\s·,-]+|[\s·,-]+$/g, "")).filter(Boolean).join(", ");
    const says = floorIn(area, floors);
    if (says && says.id !== next?.id) area = "";
    const location = next ? placeText(next, area, floors).slice(0, 300) : area || "Other place";
    await run(`UPDATE ${table} SET floor_id=?, location=? WHERE id=?`, next?.id ?? null, location, id);
    // The request shows the places of all its GINs together ("1st floor + 2nd floor").
    if (source === "gin") for (const l of await all<any>("SELECT DISTINCT request_line_id id FROM mr_gin_lines WHERE gin_id=?", id)) {
      const places = (await all<any>("SELECT g.location FROM mr_gin_lines gl JOIN mr_gins g ON g.id=gl.gin_id WHERE gl.request_line_id=? ORDER BY g.id", l.id)).map((g) => s(g.location)).filter(Boolean);
      await run("UPDATE mr_request_lines SET issue_location=? WHERE id=?", [...new Set(places)].join(" + "), l.id);
    }
    await log(ctx, source === "issue" ? "issue" : "request", source === "issue" ? id : x.request_id, x.number, "Floor changed", { field: "floor", old: was || old?.name || "none", new: location });
    return { id, notice: next ? `${x.number} is now on ${next.name}.` : `${x.number} is not on a floor now.` };
  });
}

// ---------- users (admin) ----------
/** Position / job title (e.g. Site Engineer): filled in automatically as "Requester's role" on that person's requests. */
export async function setUserTitle(ctx: Ctx, userId: number, titleIn: unknown): Promise<Result> {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can change a user's position.");
  const title = s(titleIn).slice(0, 80);
  const u = await one<any>("SELECT * FROM users WHERE id=? AND deleted_at IS NULL", userId) || fail("User not found.");
  if ((u.job_title ?? "") === title) return { notice: "No change." };
  await run("UPDATE users SET job_title=? WHERE id=?", title || null, userId);
  await log(ctx, "settings", null, "Users", "Position changed", { note: `${u.name}: ${u.job_title || "none"} → ${title || "none"}` });
  return { notice: `Position saved for ${u.name}.` };
}

/**
 * A phone number as it is saved: spaces, dashes, dots and brackets dropped; "00…" becomes "+…"; a UAE local number
 * (10 digits starting with 0, e.g. 050 123 4567) becomes +971…, so a WhatsApp link works. Empty stays empty.
 */
export function cleanPhone(raw: unknown): string {
  let p = s(raw).replace(/[\s\-().]/g, "");
  if (!p) return "";
  if (p.startsWith("00")) p = "+" + p.slice(2);
  if (/^0\d{9}$/.test(p)) p = "+971" + p.slice(1);
  if (!/^\+?\d{7,15}$/.test(p)) fail("Phone number: use digits only, for example +971 50 123 4567.");
  return p;
}
/** The user's phone number and whether it is on WhatsApp (Owner/Admin only). */
export async function setUserPhone(ctx: Ctx, userId: number, phoneIn: unknown, whatsappIn: unknown): Promise<Result> {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can change a user's phone number.");
  const phone = cleanPhone(phoneIn);
  const wa = phone && s(whatsappIn) === "1" ? 1 : 0;
  const u = await one<any>("SELECT * FROM users WHERE id=? AND deleted_at IS NULL", userId) || fail("User not found.");
  if ((u.phone ?? "") === phone && Number(u.phone_whatsapp) === wa) return { notice: "No change." };
  await run("UPDATE users SET phone=?, phone_whatsapp=? WHERE id=?", phone || null, wa, userId);
  await log(ctx, "settings", null, "Users", "Phone changed", { note: `${u.name}: ${u.phone || "none"} → ${phone || "none"}${wa ? " (WhatsApp)" : ""}` });
  return { notice: `Phone saved for ${u.name}.` };
}

export async function createUser(ctx: Ctx, input: { name: unknown; email: unknown; password: unknown; is_admin?: unknown; pages?: string[]; job_title?: unknown; phone?: unknown; phone_whatsapp?: unknown }): Promise<Result> {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can add users.");
  const name = s(input.name);
  const email = s(input.email).toLowerCase();
  const pw = s(input.password);
  if (!name) fail("Name is required.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("A valid email is required.");
  if (pw.length < 6) fail("Password must be at least 6 characters.");
  const phone = cleanPhone(input.phone);
  if (!phone) fail("Phone number is required.");
  if (await val("SELECT id FROM users WHERE email=?", email)) fail("A user with that email already exists.");
  const id = (await run("INSERT INTO users (name, email, password_hash, is_admin, created_at, job_title, phone, phone_whatsapp) VALUES (?,?,?,?,?,?,?,?)",
    name, email, hashPassword(pw), s(input.is_admin) === "1" ? 1 : 0, now(), s(input.job_title).slice(0, 80) || null, phone, s(input.phone_whatsapp) === "1" ? 1 : 0)).id;
  const pages = s(input.is_admin) === "1" ? [] : (input.pages ?? []).filter((p) => PAGES[p]);
  for (const p of new Set(pages)) await run("INSERT IGNORE INTO user_pages (user_id, page) VALUES (?,?)", id, p);
  await log(ctx, "settings", null, "Users", "User added", { note: `${name} <${email}>${pages.length ? ` · pages: ${pages.map((p) => PAGES[p]).join(", ")}` : ""}` });
  return { id, notice: `${name} added.` };
}
export async function setPassword(ctx: Ctx, userId: number, pw: unknown): Promise<Result> {
  if (!ctx.who.isAdmin && ctx.who.id !== userId) fail("Only Owner/Admin can reset other people's passwords.");
  if (s(pw).length < 6) fail("Password must be at least 6 characters.");
  if (!(await run("UPDATE users SET password_hash=? WHERE id=? AND deleted_at IS NULL", hashPassword(s(pw)), userId)).changes) fail("User not found.");
  return { notice: "Password changed." };
}
/** Make someone Owner/Admin (every page, Users and Settings) or take it away. There is always at least one active Owner/Admin. */
export async function setUserAdmin(ctx: Ctx, userId: number, admin: boolean): Promise<Result> {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can do this.");
  if (!admin && userId === ctx.who.id) fail("You cannot remove Owner/Admin from yourself. Ask another Owner/Admin.");
  return await tx(async () => {
    const u = await one<any>("SELECT * FROM users WHERE id=? AND deleted_at IS NULL", userId) || fail("User not found.");
    if (!!u.is_admin === admin) return { notice: admin ? `${u.name} is already Owner/Admin.` : `${u.name} is not Owner/Admin.` };
    if (admin && !u.active) fail(`Activate ${u.name} first.`);
    if (!admin && Number(await val("SELECT COUNT(*) FROM users WHERE is_admin=1 AND active=1 AND deleted_at IS NULL AND id<>?", userId)) === 0) fail("There must be at least one active Owner/Admin.");
    await run("UPDATE users SET is_admin=? WHERE id=?", admin ? 1 : 0, userId);
    await log(ctx, "settings", null, "Users", admin ? "Made Owner/Admin" : "Owner/Admin removed", { note: `${u.name} <${u.email}>` });
    return { notice: admin ? `${u.name} is now Owner/Admin: every page, including Users and Settings.` : `${u.name} is no longer Owner/Admin. They now see only the pages ticked for them.` };
  });
}
export async function setUserActive(ctx: Ctx, userId: number, active: boolean): Promise<Result> {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can do this.");
  if (userId === ctx.who.id) fail("You cannot deactivate yourself.");
  if (!(await run("UPDATE users SET active=? WHERE id=? AND deleted_at IS NULL", active ? 1 : 0, userId)).changes) fail("User not found.");
  if (!active) await run("DELETE FROM sessions WHERE user_id=?", userId);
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
  ["mr_issues", ["issued_by"]],
  ["mr_issue_returns", ["returned_by"]],
  ["mr_line_returns", ["returned_by"]],
  ["mr_tool_complaints", ["reported_by", "repair_by", "closed_by"]],
];
/** What deleting this person touches: shown in the confirm box before it happens. */
export async function userFootprint(userId: number) {
  let hasRecords = false;
  for (const [t, cols] of USER_RECORDS) {
    if (await val(`SELECT 1 FROM ${t} WHERE ${cols.map((c) => `${c}=?`).join(" OR ")} LIMIT 1`, ...cols.map(() => userId))) { hasRecords = true; break; }
  }
  const open = Number(await val("SELECT COUNT(*) FROM mr_requests WHERE requested_by=? AND closed_at IS NULL AND cancelled_at IS NULL", userId));
  /** Roles nobody else active holds in that company: that work stops until someone else gets the role. */
  const onlyOne = (await all<any>(
    `SELECT DISTINCT r.role, c.name company FROM mr_roles r JOIN companies c ON c.id=r.company_id WHERE r.user_id=?
     AND NOT EXISTS (SELECT 1 FROM mr_roles o JOIN users u ON u.id=o.user_id WHERE o.company_id=r.company_id AND o.role=r.role AND o.user_id<>r.user_id AND u.active=1)`, userId,
  )).map((r) => `${ROLES[r.role] ?? r.role} (${r.company})`);
  return { hasRecords, open, onlyOne };
}
/**
 * Delete a user for good. Sign-in, email, password, roles, page access and email links go.
 * Someone with saved work keeps only their name, so old MRFs, LPOs, GRNs, GINs and the history still say who did what;
 * anyone else is removed completely. Either way the email address can be used for a new user.
 */
export async function deleteUser(ctx: Ctx, userId: number): Promise<Result> {
  if (!ctx.who.isAdmin) fail("Only Owner/Admin can delete users.");
  if (userId === ctx.who.id) fail("You cannot delete yourself.");
  return await tx(async () => {
    const u = await one<any>("SELECT * FROM users WHERE id=? AND deleted_at IS NULL", userId) || fail("User not found.");
    const { hasRecords } = await userFootprint(userId);
    for (const t of ["sessions", "user_pages", "mr_roles", "mr_email_actions", "mr_push_subs"]) await run(`DELETE FROM ${t} WHERE user_id=?`, userId);
    if (hasRecords) {
      // ".invalid" can never receive mail; an unusable hash can never match a password
      await run("UPDATE users SET active=0, is_admin=0, phone=NULL, phone_whatsapp=0, email=?, password_hash=?, deleted_at=? WHERE id=?", `deleted-${userId}@deleted.invalid`, hashPassword(crypto.randomUUID()), now(), userId);
    } else {
      await run("UPDATE app_email_settings SET updated_by=NULL WHERE updated_by=?", userId);
      await run("UPDATE app_wa_settings SET updated_by=NULL WHERE updated_by=?", userId);
      await run("DELETE FROM users WHERE id=?", userId);
    }
    await log(ctx, "settings", null, "Users", "User deleted", { note: hasRecords ? `${u.name} (name kept on old records)` : u.name });
    const listed = Number(await val("SELECT COUNT(*) FROM mr_settings WHERE name IN ('report_to','new_request_cc') AND INSTR(LOWER(value), LOWER(?)) > 0", u.email)) > 0;
    return { notice: `${u.name} is deleted for good.${hasRecords ? " Their name stays on old records." : ""}${listed ? ` ${u.email} is still typed in Settings as an address that gets emails; remove it there too.` : ""}` };
  });
}

export { requestStatus };

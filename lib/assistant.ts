// The chat / voice helper for store keepers: turns what they type or say into a material request,
// a goods-received note (GRN) or a stock change. It runs on this server only (lib/chat-engine.ts), with no
// outside service or key. The chat only fills in a draft; the person presses Confirm, and the same checks as
// the normal forms run (lib/mr.ts). Nothing is saved by the chat itself.
import { all } from "@/lib/db";
import { MAX_LINES, keptUnit, receiveTurn, requestReply, requestTurn, saysYes, stockTurn, unitsOf } from "@/lib/chat-engine";
import { geminiRewrite, type GeminiContext } from "@/lib/gemini";
import { canPage, canRaise, freeStock, getPoLines, keepsSite, poCanEdit, sites, stockSites } from "@/lib/queries";
import { cleanLpoDraft, describeLpo, lpoData, lpoMissing, lpoTurn, type LpoData, type LpoDraft } from "@/lib/chat-lpo";
import { receivingSites, waitingPos } from "@/lib/receiving";
import { UNITS, qtyFmt } from "@/lib/shared";
import { floorsBySite } from "@/lib/floors";
import { fromAlt, hasAlt, qtyBoth } from "@/lib/units";
import type { Who } from "@/lib/auth";

export type Mode = "request" | "receive" | "stock" | "lpo";
export const MODES: Mode[] = ["request", "receive", "stock", "lpo"];
export type AnyData = RequestData | ReceiveData | StockData | LpoData;
export type ChatMsg = { role: "user" | "assistant"; text: string };

/** Always on; MR_ASSISTANT=0 turns the chat off. */
export const assistantReady = () => process.env.MR_ASSISTANT !== "0";

/** Who may use each chat: the same people as the page it fills in. */
export const canChat = (w: Who, mode: Mode) => (mode === "request" ? canRaise(w) : mode === "lpo" ? canPage(w, "pos") && poCanEdit(w) : canPage(w, mode === "receive" ? "receiving" : "stock"));

export async function dataFor(mode: Mode, cid: number, w: Who): Promise<AnyData> {
  return mode === "request" ? await requestData(cid) : mode === "receive" ? await receiveData(cid, w) : mode === "lpo" ? await lpoData(cid) : await stockData(cid, w);
}

// ---------- what the chat knows: the company's own data, limited to what this person may use ----------

export type RequestData = {
  sites: { id: number; name: string; code: string; store: string; zones: string[] }[];
  items: { id: number; name: string; unit: string; tool: boolean; free: Record<number, number>; alt_unit?: string | null }[];
};
export type ReceiveData = {
  pos: { id: number; number: string; supplier: string; site_id: number; store: string; delivery_date: string | null; zones: string[];
    lines: { id: number; description: string; unit: string; rest: number; has_expiry: boolean }[] }[];
};
export type StockData = {
  stores: { id: number; name: string; store: string; canChange: boolean }[];
  items: { id: number; name: string; unit: string; tool: boolean; reorder: number; bal: Record<number, number>; alt_unit?: string | null; alt_per?: number | null }[];
};

async function zonesBySite(cid: number): Promise<Record<number, string[]>> {
  const out: Record<number, string[]> = {};
  for (const z of await all<any>("SELECT z.site_id, z.name FROM mr_zones z JOIN mr_sites s ON s.id=z.site_id WHERE s.company_id=? ORDER BY z.name", cid)) (out[z.site_id] ||= []).push(z.name);
  for (const [site, floors] of Object.entries(await floorsBySite(cid))) { const list = (out[Number(site)] ||= []); for (const f of floors) if (!list.some((z) => z.toLowerCase() === f.name.toLowerCase())) list.push(f.name); }
  return out;
}

export async function requestData(cid: number): Promise<RequestData> {
  const zones = await zonesBySite(cid);
  const siteList = (await sites(cid)).map((s) => ({ id: Number(s.id), name: String(s.name), code: String(s.code || ""), store: String(s.store_name), zones: zones[s.id] || [] }));
  const items = (await all<any>("SELECT id, name, unit, is_tool, alt_unit FROM mr_items WHERE company_id=? AND hidden=0 ORDER BY name", cid))
    .map((i) => ({ id: Number(i.id), name: String(i.name), unit: String(i.unit), tool: !!i.is_tool, free: {} as Record<number, number>, alt_unit: (i.alt_unit as string | null) || null }));
  const held = await all<any>(
    `SELECT l.item_id, l.site_id FROM mr_stock_ledger l JOIN mr_items i ON i.id=l.item_id
     WHERE i.company_id=? AND i.hidden=0 GROUP BY l.item_id, l.site_id HAVING SUM(l.qty) > 0`, cid);
  for (const h of held) {
    const it = items.find((i) => i.id === Number(h.item_id));
    const f = it ? await freeStock(it.id, Number(h.site_id)) : 0;
    if (it && f > 0) it.free[Number(h.site_id)] = f;
  }
  return { sites: siteList, items };
}

export async function receiveData(cid: number, w: Who): Promise<ReceiveData> {
  const stores = await receivingSites(cid, w);
  const zones = await zonesBySite(cid);
  const pos: ReceiveData["pos"] = [];
  for (const p of await waitingPos(cid, stores.map((s) => s.id))) {
    const lines = (await getPoLines(p.id)).filter((l: any) => Number(l.received_qty) < Number(l.qty) - 1e-9).map((l: any) => ({
      id: Number(l.id), description: String(l.description), unit: String(l.unit), rest: Number(l.qty) - Number(l.received_qty), has_expiry: !!l.has_expiry,
    }));
    pos.push({ id: Number(p.id), number: String(p.number), supplier: String(p.supplier_name), site_id: Number(p.site_id), store: String(p.store_name),
      delivery_date: p.delivery_date || null, zones: zones[p.site_id] || [], lines });
  }
  return { pos };
}

export async function stockData(cid: number, w: Who): Promise<StockData> {
  const seen = await stockSites(cid, w);
  const stores = seen.map((s) => ({ id: Number(s.id), name: String(s.name), store: String(s.store_name), canChange: keepsSite(w, Number(s.id)) }));
  const items = (await all<any>("SELECT id, name, unit, is_tool, reorder_level, alt_unit, alt_per FROM mr_items WHERE company_id=? AND hidden=0 ORDER BY name", cid))
    .map((i) => ({ id: Number(i.id), name: String(i.name), unit: String(i.unit), tool: !!i.is_tool, reorder: Number(i.reorder_level || 0), bal: {} as Record<number, number>, alt_unit: i.alt_unit as string | null, alt_per: i.alt_per === null ? null : Number(i.alt_per) }));
  const ids = new Set(stores.map((s) => s.id));
  for (const b of await all<any>(
    `SELECT l.item_id, l.site_id, SUM(l.qty) bal FROM mr_stock_ledger l JOIN mr_items i ON i.id=l.item_id
     WHERE i.company_id=? AND i.hidden=0 GROUP BY l.item_id, l.site_id`, cid)) {
    const it = items.find((i) => i.id === Number(b.item_id));
    if (it && ids.has(Number(b.site_id))) it.bal[Number(b.site_id)] = Math.round(Number(b.bal) * 1e6) / 1e6;
  }
  return { stores, items };
}

// ---------- drafts: what the chat fills in, cleaned against the data before anyone sees it ----------
// "ask" is what the chat asked last, so a short answer ("8 am", "20", "the first one") goes to the right place.

export type RequestDraft = {
  site_id: number | null; required_by: string | null; delivery_location: string | null; notes: string | null;
  lines: { description: string; unit: string; qty: number | null; is_tool: boolean; purpose: string | null }[];
  ask?: string | null; when_date?: string | null; when_time?: string | null;
  /** "Which one do you mean?", and the ones to ask after it. other = the person's own words, when they fit nothing on the list. */
  choose?: { qty: number | null; unit: string | null; options: string[]; other?: string; more?: number } | null; // more: 1 = added to the quantity there, -1 = taken off it
  choose_more?: { qty: number | null; unit: string | null; options: string[]; other?: string; more?: number }[] | null;
  /** "No more items" was said, so the chat moves on to site and time. */
  items_done?: boolean;
};
export type ReceiveDraft = {
  po_id: number | null; location: string | null; dn_ref: string | null;
  lines: { po_line_id: number; qty: number | null; rejected: number | null; reject_reason: string | null; batch_date: string | null; expiry_date: string | null }[];
  ask?: string | null; po_options?: number[] | null;
  /** The LPO lines to choose from when it asks "which one is it?". */
  line_options?: number[] | null;
};
export type StockDraft = { kind: "count" | "adjust" | null; item_id: number | null; site_id: number | null; qty: number | null; reason: string | null; ask?: string | null; /** The unit qty is in. */ unit?: string | null; /** The person counts it in the second unit (wheelbarrows): a plain number is that too. */ alt?: boolean; /** Items to choose from when it asks "which item do you mean?". */ options?: number[] | null };
export type Draft = RequestDraft | ReceiveDraft | StockDraft | LpoDraft;

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "") || null;
const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const dateOnly = (v: unknown) => { const t = str(v, 10); return t && /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null; };
const lower = (t: string) => t.trim().toLowerCase();
const askOf = (v: unknown) => { const t = str(v, 30); return t && /^[a-z_]+(:\d+)?$/.test(t) ? t : null; };
const timeOnly = (v: unknown) => { const t = str(v, 5); return t && /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : null; };

/** "YYYY-MM-DDTHH:MM" (the form's datetime-local); null when it is not a real date and time. */
export function cleanWhen(v: unknown): string | null {
  const t = str(v, 25);
  const m = t && /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(t);
  if (!m) return null;
  const [, d, hh, mm] = m;
  if (Number(hh) > 23 || Number(mm) > 59 || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) return null;
  return `${d}T${hh}:${mm}`;
}

export function cleanRequestDraft(data: RequestData, raw: any): RequestDraft {
  const site = data.sites.find((s) => s.id === Number(raw?.site_id)) || (data.sites.length === 1 ? data.sites[0] : null);
  const lines: RequestDraft["lines"] = [];
  for (const l of Array.isArray(raw?.lines) ? raw.lines.slice(0, MAX_LINES) : []) {
    const description = str(l?.description, 120);
    if (!description) continue;
    // The unit said when the store keeps the item in it. Another unit is never swapped with the same number
    // (20 kg of nails is not 20 boxes): the quantity is cleared, so it is asked again.
    const said = UNITS.includes(String(l?.unit)) ? String(l.unit) : null;
    const units = unitsOf(data, description);
    const kept = said && units.length ? keptUnit(said, units) : said;
    const unit = kept || units[0] || "pcs";
    const named = data.items.filter((i) => lower(i.name) === lower(description));
    const item = named.find((i) => i.unit === unit) || named[0];
    const qty = said && !kept ? null : numOrNull(l?.qty);
    lines.push({ description: item ? item.name : description, unit, qty: qty !== null && qty > 0 ? qty : null, is_tool: item ? item.tool : !!l?.is_tool, purpose: str(l?.purpose, 200) });
  }
  const when_date = dateOnly(raw?.when_date);
  const when_time = timeOnly(raw?.when_time);
  const required_by = when_date && when_time ? cleanWhen(`${when_date}T${when_time}`) : cleanWhen(raw?.required_by);
  const choice = (ch: any): NonNullable<RequestDraft["choose"]> | null => {
    const other = str(ch?.other, 120);
    const known = (o: string) => o === other || data.items.some((i) => i.name === o) || lines.some((l) => l.description === o);
    const options = (Array.isArray(ch?.options) ? ch.options : []).map((o: unknown) => str(o, 120)).filter((o: string | null) => o && known(o)).slice(0, 5);
    return options.length ? { qty: numOrNull(ch.qty), unit: UNITS.includes(String(ch.unit)) ? String(ch.unit) : null, options, ...(other ? { other } : {}), ...(ch.more === 1 || ch.more === -1 ? { more: ch.more } : {}) } : null;
  };
  const [choose = null, ...more] = [raw?.choose, ...(Array.isArray(raw?.choose_more) ? raw.choose_more.slice(0, MAX_LINES) : [])].map(choice).filter((c) => c !== null);
  return { site_id: site?.id ?? null, required_by, delivery_location: str(raw?.delivery_location, 120), notes: str(raw?.notes, 500), lines,
    ask: askOf(raw?.ask), when_date: when_date ?? (required_by ? required_by.slice(0, 10) : null), when_time: when_time ?? (required_by ? required_by.slice(11, 16) : null), choose, choose_more: more.length ? more : null, items_done: raw?.items_done === true };
}

export function cleanReceiveDraft(data: ReceiveData, raw: any): ReceiveDraft {
  const po = data.pos.find((p) => p.id === Number(raw?.po_id)) || (data.pos.length === 1 ? data.pos[0] : null);
  const lines: ReceiveDraft["lines"] = [];
  if (po) {
    for (const l of Array.isArray(raw?.lines) ? raw.lines : []) {
      const pl = po.lines.find((x) => x.id === Number(l?.po_line_id));
      if (!pl || lines.some((x) => x.po_line_id === pl.id)) continue;
      const qty = numOrNull(l?.qty);
      const rej = numOrNull(l?.rejected);
      lines.push({
        po_line_id: pl.id, qty: qty !== null && qty >= 0 ? qty : null, rejected: rej !== null && rej > 0 ? rej : null, reject_reason: str(l?.reject_reason, 120),
        batch_date: pl.has_expiry ? dateOnly(l?.batch_date) : null, expiry_date: pl.has_expiry ? dateOnly(l?.expiry_date) : null,
      });
    }
  }
  const po_options = Array.isArray(raw?.po_options) ? raw.po_options.map(Number).filter((id: number) => data.pos.some((p) => p.id === id)).slice(0, 5) : [];
  const line_options = Array.isArray(raw?.line_options) ? raw.line_options.map(Number).filter((id: number) => po?.lines.some((x) => x.id === id)).slice(0, 60) : [];
  return { po_id: po?.id ?? null, location: str(raw?.location, 120), dn_ref: str(raw?.dn_ref, 60), lines, ask: askOf(raw?.ask), po_options: po_options.length ? po_options : null, ...(line_options.length ? { line_options } : {}) };
}

export function cleanStockDraft(data: StockData, raw: any): StockDraft {
  const kind = raw?.kind === "count" || raw?.kind === "adjust" ? raw.kind : null;
  const item = data.items.find((i) => i.id === Number(raw?.item_id)) || null;
  const changeable = data.stores.filter((s) => s.canChange);
  const site = changeable.find((s) => s.id === Number(raw?.site_id)) || (changeable.length === 1 && kind ? changeable[0] : null);
  let qty = numOrNull(raw?.qty);
  // Counted in another unit than when it was said (changed over to m³ meanwhile): worked out again, or asked again.
  const was = str(raw?.unit, 40);
  if (item && was && was !== item.unit && qty !== null) qty = hasAlt(item) && item.alt_unit === was ? fromAlt(item, qty) : null;
  const options = Array.isArray(raw?.options) ? raw.options.map(Number).filter((id: number) => data.items.some((i) => i.id === id)).slice(0, 6) : [];
  return { kind, item_id: item?.id ?? null, site_id: site?.id ?? null, qty, reason: str(raw?.reason, 200), ask: askOf(raw?.ask), ...(item && was ? { unit: item.unit } : {}), ...(item && hasAlt(item) && raw?.alt === true ? { alt: true } : {}), ...(options.length ? { options } : {}) };
}

/** What is still needed before Confirm can send it, in plain words. Empty = ready. */
export function missingFor(mode: Mode, data: AnyData, d: Draft): string[] {
  if (mode === "lpo") return lpoMissing(data as LpoData, d as LpoDraft);
  const m: string[] = [];
  if (mode === "request") {
    const r = d as RequestDraft;
    if (!r.site_id) m.push("which site it is for");
    if (!r.required_by) m.push("the date and time it is needed by");
    if (!r.lines.length) m.push("at least one item");
    for (const l of r.lines) if (!l.qty) m.push(`how many ${l.description}`);
  } else if (mode === "receive") {
    const r = d as ReceiveDraft;
    const po = (data as ReceiveData).pos.find((p) => p.id === r.po_id);
    if (!po) { m.push("which LPO the delivery is for"); return m; }
    if (!r.location) m.push("where the goods were placed");
    const counted = r.lines.filter((l) => (l.qty || 0) > 0 || (l.rejected || 0) > 0);
    if (!counted.length) m.push("how much of each item arrived");
    for (const l of r.lines) {
      const pl = po.lines.find((x) => x.id === l.po_line_id)!;
      if ((l.qty || 0) > pl.rest + 1e-9) m.push(`${pl.description}: only ${qtyFmt(pl.rest)} ${pl.unit} is still to come`);
      if ((l.rejected || 0) > 0 && !l.reject_reason) m.push(`why ${pl.description} was rejected`);
      if (pl.has_expiry && (l.qty || 0) > 0 && !l.batch_date && !l.expiry_date) m.push(`the batch or expiry date of ${pl.description}`);
    }
  } else {
    const s = d as StockDraft;
    if (!s.kind) return m; // only a question: nothing to confirm
    if (!s.item_id) m.push("which item");
    if (!s.site_id) m.push("which store");
    if (s.qty === null || (s.kind === "adjust" && !s.qty) || (s.kind === "count" && s.qty < 0)) m.push(s.kind === "count" ? "how many you counted" : "how much to add or take off");
    if (!s.reason) m.push("the reason (count, damage, found…)");
  }
  return m;
}

export type Row = { label: string; value: string };

function whenText(v: string | null) {
  if (!v) return "";
  const d = new Date(`${v.slice(0, 10)}T12:00:00Z`);
  return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}, ${v.slice(11, 16)}`;
}

/** The draft in plain words, for the card above Confirm. */
export function describeDraft(mode: Mode, data: AnyData, d: Draft): Row[] {
  if (mode === "lpo") return describeLpo(data as LpoData, d as LpoDraft);
  const rows: Row[] = [];
  if (mode === "request") {
    const r = d as RequestDraft;
    const site = (data as RequestData).sites.find((x) => x.id === r.site_id);
    if (site) rows.push({ label: "Site", value: site.name });
    if (r.required_by) rows.push({ label: "Needed by", value: whenText(r.required_by) });
    if (r.delivery_location) rows.push({ label: "Deliver to", value: r.delivery_location });
    r.lines.forEach((l, i) => rows.push({ label: `Item ${i + 1}`, value: `${l.qty ? `${qtyFmt(l.qty)} ${l.unit} ` : "? "}${l.description}${l.is_tool ? " (tool)" : ""}${l.purpose ? ` · for ${l.purpose}` : ""}` }));
    if (r.notes) rows.push({ label: "Note", value: r.notes });
  } else if (mode === "receive") {
    const r = d as ReceiveDraft;
    const po = (data as ReceiveData).pos.find((p) => p.id === r.po_id);
    if (po) rows.push({ label: "LPO", value: `${po.number} · ${po.supplier}` });
    if (r.location) rows.push({ label: "Placed at", value: r.location });
    if (r.dn_ref) rows.push({ label: "Delivery note", value: r.dn_ref });
    for (const l of r.lines) {
      const pl = po?.lines.find((x) => x.id === l.po_line_id);
      if (!pl) continue;
      const bits = [`${qtyFmt(l.qty || 0)} ${pl.unit} good`];
      if (l.rejected) bits.push(`${qtyFmt(l.rejected)} rejected${l.reject_reason ? ` (${l.reject_reason})` : ""}`);
      if (l.expiry_date) bits.push(`expires ${l.expiry_date}`); else if (l.batch_date) bits.push(`batch ${l.batch_date}`);
      rows.push({ label: pl.description, value: bits.join(" · ") });
    }
  } else {
    const s = d as StockDraft;
    if (!s.kind) return rows;
    const sd = data as StockData;
    const item = sd.items.find((i) => i.id === s.item_id);
    const store = sd.stores.find((x) => x.id === s.site_id);
    rows.push({ label: "Change", value: s.kind === "count" ? "Set to what was counted" : (s.qty || 0) < 0 ? "Take off" : "Add" });
    if (item) rows.push({ label: "Item", value: item.name });
    if (store) rows.push({ label: "Store", value: store.store });
    if (s.qty !== null && item) {
      const now = store ? item.bal[store.id] || 0 : null;
      rows.push({ label: s.kind === "count" ? "Counted" : "Quantity", value: `${s.kind === "adjust" && s.qty > 0 ? "+" : ""}${qtyBoth(item, s.qty)}${now !== null ? ` · now ${qtyBoth(item, now)}` : ""}` });
    }
    if (s.reason) rows.push({ label: "Reason", value: s.reason });
  }
  return rows;
}

/** Ready to confirm: something to send and nothing missing. A stock question with no change is never "ready". */
export const isReady = (mode: Mode, d: Draft, missing: string[]) => !missing.length && (mode !== "stock" || !!(d as StockDraft).kind) && (mode !== "lpo" || (d as LpoDraft).lines.length > 0);

export function emptyDraft(mode: Mode): Draft {
  if (mode === "request") return { site_id: null, required_by: null, delivery_location: null, notes: null, lines: [] };
  if (mode === "receive") return { po_id: null, location: null, dn_ref: null, lines: [] };
  if (mode === "lpo") return { site_id: null, supplier_id: null, delivery_date: null, payment_terms: null, notes: null, lines: [] };
  return { kind: null, item_id: null, site_id: null, qty: null, reason: null };
}

// ---------- one chat turn ----------

/** A tap button under the reply: label is shown, say is sent as if typed. */
export type Quick = { label: string; say: string };
export type TurnOut =
  | { ok: true; reply: string; draft: Draft; missing: string[]; ready: boolean; rows: Row[]; quick?: Quick[] }
  | { ok: false; message: string };

const MAX_MSGS = 20;
const MAX_LEN = 1000;

/** Recent messages only, each cut to a sane length, starting with the person's words (the API needs user first). */
export function trimHistory(msgs: unknown): ChatMsg[] {
  const list = (Array.isArray(msgs) ? msgs : [])
    .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m?.text === "string" && m.text.trim())
    .map((m: any) => ({ role: m.role as ChatMsg["role"], text: String(m.text).trim().slice(0, MAX_LEN) }))
    .slice(-MAX_MSGS);
  while (list.length && list[0].role !== "user") list.shift();
  return list;
}

export function cleanDraft(mode: Mode, data: AnyData, raw: any): Draft {
  if (mode === "request") return cleanRequestDraft(data as RequestData, raw);
  if (mode === "lpo") return cleanLpoDraft(data as LpoData, raw);
  if (mode === "receive") return cleanReceiveDraft(data as ReceiveData, raw);
  return cleanStockDraft(data as StockData, raw);
}

/** The names Gemini may use when it tidies up a message (only when GEMINI_API_KEY is set). */
function geminiContext(mode: Mode, data: AnyData, history: ChatMsg[]): GeminiContext {
  const prev = [...history].reverse().find((m) => m.role === "assistant");
  if (mode === "lpo") { const d = data as LpoData; return { lastQuestion: prev?.text || null, names: [{ label: "Requests", list: d.requests.map((r) => `${r.number} (${r.site})`) }, { label: "Items to buy", list: [...new Set(d.requests.flatMap((r) => r.lines.map((l) => l.description)))] }] }; }
  if (mode === "request") { const d = data as RequestData; return { lastQuestion: prev?.text || null, names: [{ label: "Items", list: d.items.map((i) => `${i.name} (${i.unit})`) }, { label: "Sites", list: d.sites.map((s) => s.name) }] }; }
  if (mode === "receive") { const d = data as ReceiveData; return { lastQuestion: prev?.text || null, names: [{ label: "LPOs", list: d.pos.map((p) => `${p.number} from ${p.supplier}`) }, { label: "Items on them", list: [...new Set(d.pos.flatMap((p) => p.lines.map((l) => l.description)))] }, { label: "Places", list: [...new Set(d.pos.flatMap((p) => p.zones))] }] }; }
  const d = data as StockData;
  return { lastQuestion: prev?.text || null, names: [{ label: "Items", list: d.items.map((i) => `${i.name} (${i.unit})`) }, { label: "Stores", list: d.stores.map((s) => s.store) }] };
}

/** The helper did not understand the message. */
export const confused = (reply: string) => /^Sorry, I did not get that/.test(reply);

/** One chat turn, worked out here from the person's latest words and the draft so far. */
export async function chatTurn(mode: Mode, data: AnyData, history: ChatMsg[], draft: Draft): Promise<TurnOut> {
  if (!assistantReady()) return { ok: false, message: "The chat helper is switched off on this server. Use the normal form." };
  const last = history[history.length - 1];
  if (!last || last.role !== "user") return { ok: false, message: "Say or type something first." };
  // At the last step a plain "yes" saves it: the screen presses Confirm when the draft says "send".
  // "ok remove cement" or "send it to Villa" is a change: it goes on below, and the summary is read back again.
  const atEnd = (draft as { ask?: string | null }).ask === "ready" && isReady(mode, draft, missingFor(mode, data, draft));
  const sendIt = (): TurnOut => {
    const send = { ...draft, ask: "send" } as Draft;
    return { ok: true, reply: mode === "request" ? "Sending your request now." : mode === "lpo" ? "Saving the draft LPO now." : "Saving it now.", draft: send, missing: [], ready: true, rows: describeDraft(mode, data, send) };
  };
  if (atEnd && saysYes(last.text)) return sendIt();
  // With a Gemini key, a long or mixed-language message is first tidied into plain English, with what is filled in so far.
  const gctx = { ...geminiContext(mode, data, history), mode, state: describeDraft(mode, data, draft).map((r) => `${r.label}: ${r.value}`).join("\n") };
  const tidy = await geminiRewrite(last.text, gctx);
  const run = (text: string) => mode === "request" ? requestTurn(data as RequestData, draft as RequestDraft, text)
    : mode === "receive" ? receiveTurn(data as ReceiveData, draft as ReceiveDraft, text)
    : mode === "lpo" ? lpoTurn(data as LpoData, draft as LpoDraft, text)
    : stockTurn(data as StockData, draft as StockDraft, text);
  // Gemini says it is a yes ("theek hai bhej do"): only when the person's own words change nothing on the draft.
  if (atEnd && tidy && saysYes(tidy)) {
    const own = run(last.text);
    const same = (d: Draft) => JSON.stringify({ ...cleanDraft(mode, data, d), ask: null });
    if (same(own.draft) === same(draft) && !/\b(but|not|no|dont|don't|change|remove|cancel|wait|instead|except)\b/i.test(last.text)) return sendIt();
    return finish(own);
  }
  let out = run(tidy || last.text);
  // When the tidied words are not understood but the person's own words are, go with their words.
  if (tidy && tidy !== last.text && confused(out.reply)) {
    const own = run(last.text);
    if (!confused(own.reply)) out = own;
  }
  return finish(out);

  function finish(out: { reply: string; draft: Draft }): TurnOut {
    let next = cleanDraft(mode, data, out.draft);
    // What is read back is always what will be saved: if the check above changed a line, say it again from the checked draft.
    if (mode === "request") {
      const items = (d: Draft) => JSON.stringify((d as RequestDraft).lines.map((l) => [l.description, l.unit, l.qty]));
      if (items(next) !== items(out.draft)) { const again = requestReply(data as RequestData, next as RequestDraft); out = again; next = again.draft; }
    }
    const missing = missingFor(mode, data, next);
    // Confirm shows only once every question is answered and the summary was read back.
    const asked = (next as { ask?: string | null }).ask;
    const ready = isReady(mode, next, missing) && (asked === "ready" || asked === "send");
    return { ok: true, reply: out.reply, draft: next, missing, ready, rows: describeDraft(mode, data, next), quick: quickFor(mode, data, next, ready) };
  }
}

/**
 * Tap buttons for the answer the chat waits for, so nobody has to type it: the site, which one of a few matches,
 * and which one of a few matches. Empty when the answer is free text (items, quantities, a date), and at the summary,
 * where the big Confirm button is the one thing to press.
 */
export function quickFor(mode: Mode, data: AnyData, draft: Draft, ready: boolean): Quick[] {
  if (ready) return [];
  const num = (labels: string[]) => labels.slice(0, 6).map((label, i) => ({ label, say: String(i + 1) }));
  if (mode === "request") {
    const r = draft as RequestDraft, rd = data as RequestData;
    if (r.choose?.options.length) return num(r.choose.options);
    if (!r.site_id && r.lines.length && rd.sites.length > 1) return rd.sites.slice(0, 6).map((s) => ({ label: s.name, say: `for ${s.name}` }));
  }
  if (mode === "receive") {
    const r = draft as ReceiveDraft, rd = data as ReceiveData;
    if (r.ask === "po_choice" && r.po_options?.length) return num(r.po_options.map((id) => rd.pos.find((p) => p.id === id)).filter(Boolean).map((p) => `${p!.number} · ${p!.supplier}`));
    // Which one of the items on the LPO: only when every choice fits, and they do not read the same.
    const po = rd.pos.find((p) => p.id === r.po_id);
    const names = (r.line_options || []).map((id) => po?.lines.find((x) => x.id === id)?.description || "");
    if (names.length > 1 && names.length <= 6 && new Set(names).size === names.length) return num(names);
  }
  if (mode === "stock") {
    const s = draft as StockDraft, sd = data as StockData;
    if (/^item(_off)?$/.test(s.ask || "") && s.options?.length) return num(s.options.map((id) => sd.items.find((i) => i.id === id)?.name || "").filter(Boolean));
  }
  if (mode === "lpo") {
    const l = draft as LpoDraft, ld = data as LpoData;
    if (l.ask === "request" && l.options?.length) return num(l.options.map((id) => ld.requests.find((x) => x.id === id)?.number || "").filter(Boolean));
    if (l.ask === "supplier" && l.options?.length) return num(l.options.map((id) => ld.suppliers.find((x) => x.id === id)?.name || "").filter(Boolean));
  }
  return [];
}

// ---------- a cap per person, so a stuck microphone cannot flood the server ----------

const turns = new Map<number, number[]>();
/** At most 200 messages per person per hour. */
export function allowTurn(userId: number, at = Date.now()): boolean {
  const recent = (turns.get(userId) || []).filter((t) => at - t < 3600_000);
  if (recent.length >= 200) { turns.set(userId, recent); return false; }
  recent.push(at);
  turns.set(userId, recent);
  return true;
}

// The LPO agent's chat: whoever raises LPOs says which request, which supplier and the prices, in one message or a few;
// the chat fills the LPO and reads it back. Confirm saves it as a DRAFT LPO: the person checks it on the LPO page and
// sends it to the supplier from there, so nothing goes to a supplier from the chat. Runs on this server only.
import { all } from "@/lib/db";
import { DAY_MONTH, amountFor, itemWords, keptUnit, knownUnit, matchFit, matchSite, norm, pickIndex, pieces, sameWord, shortName, splitRun, spokenName, takeWhen, unitWord, whenText, type Turn } from "@/lib/chat-engine";
import { setting } from "@/lib/queries";
import { money, qtyFmt } from "@/lib/shared";

export type LpoLine = { id: number; description: string; unit: string; qty: number; last_price: number | null; last_supplier: string | null };
export type LpoData = {
  requests: { id: number; number: string; site_id: number; site: string; code: string; store: string; lines: LpoLine[] }[];
  suppliers: { id: number; name: string }[];
  vat: number;
};
export type LpoDraft = {
  site_id: number | null; supplier_id: number | null; delivery_date: string | null; payment_terms: string | null; notes: string | null;
  lines: { request_line_id: number; qty: number; unit_price: number | null }[];
  ask?: string | null; options?: number[] | null;
};

/** What the LPO chat knows: every line approved to buy (with the last price paid for it) and the company's suppliers. */
export async function lpoData(cid: number): Promise<LpoData> {
  const rows = await all<any>(
    `SELECT l.id, l.description, l.unit, COALESCE(l.approved_qty, l.qty) qty, r.id rid, r.number, r.site_id, s.name site, s.code, s.store_name
     FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id JOIN mr_sites s ON s.id=r.site_id
     WHERE r.company_id=? AND l.status='to_buy' AND r.closed_at IS NULL AND r.cancelled_at IS NULL ORDER BY r.id, l.line_no`, cid);
  const last = new Map<string, { price: number; supplier: string }>();
  for (const p of await all<any>(
    `SELECT pl.description, pl.unit, pl.unit_price, sp.name supplier FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id JOIN co_suppliers sp ON sp.id=p.supplier_id
     WHERE p.company_id=? AND p.status NOT IN ('draft','cancelled','rejected') ORDER BY p.id DESC LIMIT 2000`, cid)) {
    const k = `${String(p.description).trim().toLowerCase()}|${p.unit}`;
    if (!last.has(k)) last.set(k, { price: Number(p.unit_price), supplier: String(p.supplier) });
  }
  const requests: LpoData["requests"] = [];
  for (const r of rows) {
    let req = requests.find((x) => x.id === Number(r.rid));
    if (!req) requests.push(req = { id: Number(r.rid), number: String(r.number), site_id: Number(r.site_id), site: String(r.site), code: String(r.code || ""), store: String(r.store_name), lines: [] });
    const lp = last.get(`${String(r.description).trim().toLowerCase()}|${r.unit}`);
    req.lines.push({ id: Number(r.id), description: String(r.description), unit: String(r.unit), qty: Number(r.qty), last_price: lp?.price ?? null, last_supplier: lp?.supplier ?? null });
  }
  const suppliers = (await all<any>("SELECT id, name FROM co_suppliers WHERE company_id=? AND active=1 ORDER BY name", cid)).map((s) => ({ id: Number(s.id), name: String(s.name) }));
  return { requests, suppliers, vat: Number(await setting(cid, "vat_rate", "5")) || 0 };
}

const allLines = (data: LpoData) => data.requests.flatMap((r) => r.lines.map((l) => ({ ...l, req: r })));
const lineOf = (data: LpoData, id: number) => allLines(data).find((l) => l.id === id) || null;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "") || null;

/** The draft checked against fresh data: only lines still to buy, all at one site; a known supplier; sane numbers. */
export function cleanLpoDraft(data: LpoData, raw: any): LpoDraft {
  const lines: LpoDraft["lines"] = [];
  let site: number | null = Number(raw?.site_id) || null;
  for (const l of Array.isArray(raw?.lines) ? raw.lines.slice(0, 60) : []) {
    const found = lineOf(data, Number(l?.request_line_id));
    if (!found || lines.some((x) => x.request_line_id === found.id)) continue;
    if (site === null) site = found.req.site_id;
    if (found.req.site_id !== site) continue; // one LPO delivers to one site
    const qty = num(l?.qty);
    const price = num(l?.unit_price);
    lines.push({ request_line_id: found.id, qty: qty !== null && qty > 0 && qty <= found.qty + 1e-9 ? qty : found.qty, unit_price: price !== null && price > 0 ? price : null });
  }
  if (site !== null && !data.requests.some((r) => r.site_id === site)) site = null;
  const sup = data.suppliers.find((s) => s.id === Number(raw?.supplier_id)) || null;
  const date = str(raw?.delivery_date, 10);
  const ask = str(raw?.ask, 30);
  const options = Array.isArray(raw?.options) ? raw.options.map(Number).filter((x: number) => Number.isFinite(x)).slice(0, 8) : [];
  return {
    site_id: lines.length ? site : site, supplier_id: sup?.id ?? null, delivery_date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    payment_terms: str(raw?.payment_terms, 80), notes: str(raw?.notes, 300), lines,
    ask: ask && /^[a-z_]+$/.test(ask) ? ask : null, options: options.length ? options : null,
  };
}

export function lpoMissing(data: LpoData, d: LpoDraft): string[] {
  const m: string[] = [];
  if (!d.lines.length) m.push("which request (or items) the LPO is for");
  if (!d.supplier_id) m.push("the supplier");
  for (const l of d.lines) if (!l.unit_price) m.push(`the price of ${lineOf(data, l.request_line_id)?.description || "an item"}`);
  return m;
}

export function lpoTotals(data: LpoData, d: LpoDraft) {
  const sub = Math.round(d.lines.reduce((t, l) => t + l.qty * (l.unit_price || 0), 0) * 100) / 100;
  const vat = Math.round(sub * data.vat) / 100;
  return { sub, vat, grand: Math.round((sub + vat) * 100) / 100 };
}

export function describeLpo(data: LpoData, d: LpoDraft): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  const sup = data.suppliers.find((s) => s.id === d.supplier_id);
  if (sup) rows.push({ label: "Supplier", value: sup.name });
  const req = data.requests.find((r) => r.site_id === d.site_id);
  if (req) rows.push({ label: "Deliver to", value: `${req.site} (${req.store})` });
  const reqs = [...new Set(d.lines.map((l) => lineOf(data, l.request_line_id)?.req.number).filter(Boolean))];
  if (reqs.length) rows.push({ label: reqs.length > 1 ? "Requests" : "Request", value: reqs.join(", ") });
  d.lines.forEach((l, i) => {
    const pl = lineOf(data, l.request_line_id);
    if (pl) rows.push({ label: `Item ${i + 1}`, value: `${qtyFmt(l.qty)} ${pl.unit} ${pl.description} × ${l.unit_price ? `AED ${money(l.unit_price)}` : "?"}` });
  });
  if (d.lines.length && d.lines.every((l) => l.unit_price)) rows.push({ label: "Total incl. VAT", value: `AED ${money(lpoTotals(data, d).grand)}` });
  if (d.delivery_date) rows.push({ label: "Delivery", value: whenText(d.delivery_date) });
  if (d.payment_terms) rows.push({ label: "Payment", value: d.payment_terms });
  return rows;
}

// ---------------------------------------------------------------- understanding the message

/** Words in supplier names that say nothing about which supplier it is. */
const SUP_GENERIC = new Set(["llc", "l", "c", "co", "company", "trading", "trd", "est", "establishment", "general", "contracting", "contractors", "building", "materials",
  "material", "and", "the", "of", "uae", "dubai", "sharjah", "ajman", "abu", "dhabi", "fze", "fzc", "fzco", "group", "international", "intl", "industries",
  "industry", "factory", "center", "centre", "services", "service", "enterprises", "ent", "middle", "east", "branch", "supplier", "suppliers", "supply",
  "supplies", "shop", "store", "stores", "hardware", "tools", "equipment", "ltd", "limited", "sole", "proprietorship", "spc", "opc", "by", "for", "al", "el"]);
const words = (t: string) => t.split(/[^a-z0-9]+/).filter(Boolean);

/** The supplier(s) whose distinctive words were all said. */
function findSupplier(t: string, list: LpoData["suppliers"]): { best: LpoData["suppliers"][number] | null; ties: LpoData["suppliers"] } {
  const said = words(t);
  if (!said.length) return { best: null, ties: [] };
  const scored: { s: LpoData["suppliers"][number]; hits: number; all: number }[] = [];
  for (const s of list) {
    const own = words(norm(s.name));
    const distinct = own.filter((w) => !SUP_GENERIC.has(w) && w.length > 1);
    const key = distinct.length ? distinct : own.filter((w) => w.length > 2);
    if (!key.length) continue;
    const hits = key.filter((w) => said.some((x) => x === w || (x.length >= 4 && sameWord(x, w)))).length;
    if (hits === key.length || (hits >= 2 && hits / key.length >= 0.6)) scored.push({ s, hits, all: key.length });
  }
  if (!scored.length) return { best: null, ties: [] };
  scored.sort((a, b) => b.hits - a.hits || a.all - b.all);
  const top = scored.filter((x) => x.hits === scored[0].hits && x.all === scored[0].all);
  return top.length === 1 ? { best: top[0].s, ties: [] } : { best: null, ties: top.slice(0, 5).map((x) => x.s) };
}

const RESTART = /\b(start again|start over|reset|clear all|new lpo)\b/;
const NO = /^(no|nope|nah|not yet|wait|wrong|change)\b/;
const REMOVE = /\b(remove|delete|drop|take out|take off|without)\b/;
const DATE_CUE = new RegExp(`\\b(deliver|delivery|today|tomorrow|tomorow|tommorow|tmrw|tmr|day after|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)[a-z]*\\b|\\b\\d{1,2}\\s*\\/\\s*\\d{1,2}\\b|${DAY_MONTH.source}|\\bin \\d{1,2} days?\\b`);
/** Dates and payment terms, taken out before a price is read ("cement 18 delivery 28 dec", "cement 18 30 days credit"). */
const NOT_PRICE = new RegExp(`\\bdeliver[a-z]*\\s+(?:on\\s+|by\\s+|before\\s+)?(?:${DAY_MONTH.source}|\\d{1,2}\\b)|\\b\\d{1,2}(?:\\s*:\\s*\\d{2})?\\s*(?:am|pm)\\b|${DAY_MONTH.source}|\\b\\d{1,2}\\s*\\/\\s*\\d{1,2}(?:\\s*\\/\\s*\\d{2,4})?\\b|\\bin \\d{1,2} days?\\b|\\b\\d{1,3}\\s*days?\\s*(?:credit|pdc|cdc)\\b|\\b(?:credit|pdc|cdc)\\s*\\d{1,3}\\s*days?\\b|\\bpayment\\s*(?:in|after)?\\s*\\d{1,3}\\s*days?\\b`, "g");
/** Words about the LPO itself, never the name of an item. */
const LPO_WORDS = new Set(["lpo", "po", "mrf", "mr", "req", "request", "from", "supplier", "vendor", "days", "day", "credit", "pdc", "cdc", "cod", "cash", "advance", "payment", "terms", "same", "previous", "old", "last", "time", "vat", "discount", "percent",
  "today", "tomorrow", "week", "include", "including", "excluding", "both", "raise", "create", "prepare", "at"]);
const SUPPLIER_CUE = /\b(?:from|supplier|vendor)\s+(?:is\s+)?(.+)$/;

/** Payment terms said in passing: "30 days credit", "cash", "advance", "PDC 60 days". */
function takeTerms(t: string): string | null {
  const m = /\b(\d{1,3})\s*days?\s*(credit|pdc|cdc)\b|\b(credit|pdc|cdc)\s*(\d{1,3})\s*days?\b|\bpayment\s*(?:in|after)?\s*(\d{1,3})\s*days?\b/.exec(t);
  if (m) { const days = m[1] || m[4] || m[5]; const kind = (m[2] || m[3] || "credit").toUpperCase().replace("CREDIT", "credit"); return `${days} days ${kind}`; }
  if (/\bcash on delivery\b|\bcod\b/.test(t)) return "Cash on delivery";
  if (/\b(advance|in advance|advance payment)\b/.test(t)) return "Advance payment";
  if (/\bcash\b/.test(t)) return "Cash";
  return null;
}

/** A price said as one: the number after at/@/for/aed/price, or before aed/dirham/each/per. rest = the piece without it. */
function takePrice(piece: string): { price: number | null; rest: string } {
  const m = /(?:\bat\b|@|\baed\b|\bdhs?\b|\bdirhams?\b|\bprice\b|\brate\b)\s*(?:is\s*|to\s*)?(?:aed|dhs?)?\s*(\d+(?:\.\d+)?)(?:\s*(?:aed|dhs?|dirhams?|each|per\s+[a-z]+))?/.exec(piece)
    || /(\d+(?:\.\d+)?)\s*(?:aed|dhs?|dirhams?|each|per\b|\/-|only)(?:\s+(?:each|per\s+[a-z]+))?/.exec(piece)
    || /\bfor\s+(\d+(?:\.\d+)?)(?!\s*(?:bags?|pcs|pieces?|nos|rolls?|sheets?|tons?|kgs?|sets?|box(?:es)?|drums?|pails?|buckets?|lengths?|pairs?)\b)(?![\d.])/.exec(piece);
  return m ? { price: Number(m[1]), rest: piece.replace(m[0], " ") } : { price: null, rest: piece };
}

/** The plain numbers left in a piece once the item's own ("Cement OPC 50kg", "8 mm") are gone. */
function numbersOf(piece: string, name: string): number[] {
  const own = norm(name).split(/[^a-z0-9.²³]+/).filter(Boolean);
  const w = piece.split(/[^a-z0-9.²³]+/).filter(Boolean);
  const at = w.flatMap((x, i) => (/^\d+(\.\d+)?$/.test(x) && !SIZES.test(w[i + 1] || "") && !own.some((n, j) => n === x && own[j + 1] && own[j + 1] === w[i + 1]) ? [i] : []));
  // "cement opc 50 18": the bare 50 is the bag size when another number is there.
  const size = at.length > 1 ? at.find((i) => own.includes(w[i])) : undefined;
  return at.filter((i) => i !== size).map((i) => Number(w[i]));
}
const SIZES = /^(mm|cm|inch|ft|feet|foot|w|watt|v|volt|mpa)$/;

const fresh = (): LpoDraft => ({ site_id: null, supplier_id: null, delivery_date: null, payment_terms: null, notes: null, lines: [], ask: null, options: null });

/** Every line of a request (or of one site) on the draft, keeping prices already given. */
function useLines(d: LpoDraft, list: LpoLine[], siteId: number) {
  if (d.site_id !== null && d.site_id !== siteId) d.lines = [];
  d.site_id = siteId;
  for (const l of list) if (!d.lines.some((x) => x.request_line_id === l.id)) d.lines.push({ request_line_id: l.id, qty: l.qty, unit_price: null });
}

function requestList(data: LpoData) {
  return data.requests.slice(0, 8).map((r, i) => `${i + 1}. ${r.number} · ${r.site} · ${r.lines.length} item${r.lines.length === 1 ? "" : "s"}: ${r.lines.slice(0, 3).map((l) => l.description).join(", ")}${r.lines.length > 3 ? "…" : ""}`).join("\n");
}

export function lpoTurn(data: LpoData, d0: LpoDraft, text: string): Turn<LpoDraft> {
  const d: LpoDraft = { ...d0, lines: d0.lines.map((l) => ({ ...l })) };
  const t = norm(text);
  const notes: string[] = [];
  if (!data.requests.length) return { reply: "There is nothing approved to buy right now. When the approver approves items to buy, tell me the supplier and the prices.", draft: fresh() };
  if (RESTART.test(t)) return { reply: `OK, a new LPO. Which request is it for, which supplier, and the prices?\n${requestList(data)}`, draft: { ...fresh(), ask: "request", options: data.requests.slice(0, 8).map((r) => r.id) } };
  // "no" or "change the price" asks what to change; "change the supplier to Gulf Steel" already says it.
  if (d.ask === "ready" && NO.test(t) && !/\d/.test(t) && !t.replace(/\b(no|nope|nah|not|yet|wait|wrong|change|it|is|its|the|this|that|a|i|want|to|something|please|price|prices|rate|supplier|date|delivery|quantity|qty|item|items)\b/g, " ").replace(/[^a-z0-9]/g, "")) {
    return { reply: 'OK. Say what to change: a price ("cement 18"), the supplier ("from …"), "remove 2", or the delivery date.', draft: { ...d, ask: "change" } };
  }

  // A choice from a numbered list (request or supplier) that was just shown.
  if (d.options?.length && (d.ask === "request" || d.ask === "supplier") && /^\s*(?:number|no|option)?\s*\d{1,2}\s*$|\b(first|second|third|fourth|fifth|last)\b/.test(t)) {
    const i = pickIndex(t, d.options.length);
    if (i !== null) {
      if (d.ask === "request") {
        const r = data.requests.find((x) => x.id === d.options![i]);
        if (r) useLines(d, r.lines, r.site_id);
      } else {
        d.supplier_id = data.suppliers.find((s) => s.id === d.options![i])?.id ?? d.supplier_id;
      }
      d.options = null;
      return next(data, d, notes);
    }
  }

  // Which request: its number ("MRF-JVC-2026-0011", "request 11"), its site, or the items said.
  const raw = text.toUpperCase();
  const full = data.requests.find((r) => raw.includes(r.number.toUpperCase()));
  const short = /\b(?:mrf|request|req|mr)\s*(?:no|number|#)?\s*(\d{1,5})\b/.exec(t);
  const byNo = full || (short ? data.requests.filter((r) => Number(r.number.split("-").pop()) === Number(short[1])) : []);
  const reqHit = Array.isArray(byNo) ? (byNo.length === 1 ? byNo[0] : null) : byNo;
  if (reqHit) useLines(d, reqHit.lines, reqHit.site_id);
  else if (!d.lines.length) {
    const site = matchSite(t, data.requests.map((r) => ({ id: r.site_id, name: r.site, code: r.code, store: r.store })).filter((s, i, a) => a.findIndex((x) => x.id === s.id) === i));
    if (site) {
      const reqs = data.requests.filter((r) => r.site_id === site.id);
      if (reqs.length === 1) useLines(d, reqs[0].lines, site.id);
      else {
        d.site_id = site.id;
        return { reply: `${site.name} has ${reqs.length} requests waiting to be bought. Which one is this LPO for?\n${reqs.slice(0, 8).map((r, i) => `${i + 1}. ${r.number} · ${r.lines.map((l) => l.description).slice(0, 3).join(", ")}`).join("\n")}\nSay the number.`,
          draft: { ...d, ask: "request", options: reqs.slice(0, 8).map((r) => r.id) } };
      }
    }
  }

  // The supplier: after "from …" or "supplier …", or the whole answer when the chat asked for it.
  const cue = SUPPLIER_CUE.exec(t);
  const supText = d.ask === "supplier" && !cue ? t : cue ? cue[1] : "";
  if (supText) {
    const found = findSupplier(supText, data.suppliers);
    if (found.best) d.supplier_id = found.best.id;
    else if (found.ties.length) {
      return { reply: `Which supplier do you mean?\n${found.ties.map((s, i) => `${i + 1}. ${s.name}`).join("\n")}\nSay the number.`, draft: { ...d, ask: "supplier", options: found.ties.map((s) => s.id) } };
    } else if (cue || (!/\d/.test(t) && !REMOVE.test(t) && !/\b(same|last|previous|old)\b/.test(t) && !matchFit(t, allLines(data).map((l) => ({ name: l.description }))).best)) { // "cement 18" is a price, not a supplier
      const said = supText.split(/,|\band\b|\bat\b|\bdeliver/)[0].trim();
      notes.push(`I could not find a supplier called "${said}". Say the name as it is on the Suppliers page, or add the supplier there first.`);
    }
  }

  // Payment terms and the delivery date, from the pieces that say them.
  const terms = takeTerms(t);
  if (terms) d.payment_terms = terms;
  let parts = pieces(t);
  for (const p of parts) {
    if (!DATE_CUE.test(p) || /\b(credit|pdc|cdc|payment)\b/.test(p)) continue;
    const w = takeWhen(p);
    if (w.date) d.delivery_date = w.date;
  }

  // The request's own number and its site are not items or prices.
  const itemNames = new Set(allLines(data).flatMap((l) => words(norm(l.description)))); // a site called "Block 5" does not hide the blocks
  const about = new Set([...LPO_WORDS, ...data.requests.flatMap((r) => norm(`${r.site} ${r.code} ${r.store}`).split(/[^a-z0-9]+/)).filter((x) => !itemNames.has(x))]);
  const text0 = (p: string) => (reqHit ? p.replace(norm(reqHit.number), " ").replace(short?.[0] || "\0", " ") : p);
  /** The words of a piece that can name an item, and the piece without the supplier's name. */
  const supName = words(norm(data.suppliers.find((s) => s.id === d.supplier_id)?.name || ""));
  const itemPart = (p: string) => {
    if (!SUPPLIER_CUE.test(p)) return p;
    const q = p.replace(SUPPLIER_CUE, " ");
    return itemWords(q).length || /\d/.test(q) ? q : p.split(" ").filter((x) => !supName.includes(x)).join(" "); // "from gulf steel cement 18"
  };
  const calls = (p: string) => itemWords(itemPart(p)).filter((x) => !about.has(x));
  const left = (p: string) => spokenName(calls(p).join(" ")) || calls(p).join(" ");

  // Remove an item: "remove 2", "remove the blocks", "without cement"; the rest of the message is still read.
  if (REMOVE.test(t) && d.lines.length) {
    const was = d.lines.map((l) => ({ id: l.request_line_id, name: lineOf(data, l.request_line_id)?.description || "" }));
    let did = false;
    for (const p of parts.filter((x) => REMOVE.test(x))) {
      const named = calls(p.replace(REMOVE, " ")).length > 0;
      const m = named ? matchFit(p.replace(REMOVE, " "), was, about) : null;
      const i = named ? null : pickIndex(p, was.length);
      const gone = m?.best || (m?.ties.length && m.ties.every((x) => x.name === m.ties[0].name) ? m.ties[0] : null) || (i !== null ? was[i] : null);
      if (gone) { d.lines = d.lines.filter((l) => l.request_line_id !== gone.id); notes.push(`Removed ${gone.name}. It stays approved to buy, for another LPO.`); }
      else if (named) notes.push(m!.ties.length ? `Which one should I remove: ${m!.ties.map((x) => x.name).join(" or ")}? Say the full name.` : `"${left(p.replace(REMOVE, " "))}" is not on this LPO, so nothing was removed.`);
      else continue;
      did = true;
    }
    if (did) parts = parts.filter((x) => !REMOVE.test(x));
    if (did && (!parts.length || !d.lines.length)) return next(data, d, notes);
  }

  // No request yet: the items said pick the lines (all at one site).
  const pool = d.lines.length ? d.lines.map((l) => lineOf(data, l.request_line_id)!).filter(Boolean) : allLines(data);
  const priced = new Set<number>();
  let unsure = false; // an item was named that is not clear or not here: a bare number then never goes to another line
  const priceParts = parts.filter((p) => !SUPPLIER_CUE.test(p) || /\d/.test(p)).map((p) => itemPart(text0(p)).replace(NOT_PRICE, " "));
  for (const p of priceParts.flatMap((x) => splitRun(x, pool.map((l) => l.description), about, true))) {
    if (!calls(p).length) continue;
    const named = matchFit(p, pool.map((l) => ({ id: l.id, name: l.description, unit: l.unit })), about);
    // The same item from two requests is one item with one price.
    const same = named.best ? [named.best] : named.ties.every((x) => x.name === named.ties[0].name && x.unit === named.ties[0].unit) ? named.ties : [];
    const hits = d.lines.length || same.length === 1 ? same.map((x) => pool.find((l) => l.id === x.id)!) : [];
    if (!hits.length) {
      if (named.ties.length > 1 && !same.length) { unsure = true; notes.push(`"${left(p)}" can be ${named.ties.map((x) => x.name).join(" or ")}. Say the full name with its price.`); }
      else if (!same.length && /\d/.test(p) && d.lines.length + named.near.length > 0) { unsure = true; notes.push(`"${left(p)}" is not ${d.lines.length ? "on this LPO" : "approved to buy"}, so I did not use it.`); }
      continue;
    }
    // Two items in one breath that could not be told apart: ask, never put one's price on the other.
    const own = words(norm(hits[0].description));
    const other = pool.find((l) => l.description !== hits[0].description && calls(p).some((x) => !own.some((n) => sameWord(n, x)) && words(norm(l.description)).some((n) => sameWord(n, x))));
    if (other) { unsure = true; notes.push(`I heard ${hits[0].description} and ${other.description} together. Say them one by one, like "${shortName(hits[0].description)} 18, ${shortName(other.description)} 3".`); continue; }
    for (const hit of hits) {
      if (!d.lines.some((l) => l.request_line_id === hit.id)) {
        const siteId = lineOf(data, hit.id)!.req.site_id;
        if (d.site_id !== null && d.site_id !== siteId) { notes.push(`${hit.description} is for another site, so it cannot go on this LPO.`); continue; }
        d.site_id = siteId;
        d.lines.push({ request_line_id: hit.id, qty: hit.qty, unit_price: null });
      }
      const line = d.lines.find((l) => l.request_line_id === hit.id)!;
      const unit = knownUnit(hit.unit);
      const bags = unitWord(hit.unit, null);
      // The price first ("at 18", "18 dirham"), then what is left. The numbers of the item's own name ("50kg") are neither.
      let { price, rest } = takePrice(p);
      const said = amountFor(rest, hit.description, unit ? [unit] : []);
      const kept = said.unit && unit ? keptUnit(said.unit, [unit]) : said.unit === hit.unit ? said.unit : null;
      // "make cement 40" / "cement qty 40" changes the quantity only.
      const asQty = /\b(qty|quantity|make)\b/.test(p);
      let qty: number | null = null;
      if (said.qty !== null && said.unit && !kept) {
        notes.push(`${hit.description} is approved in ${bags}, not ${unitWord(said.unit, null)}, so the LPO keeps ${qtyFmt(line.qty)} ${unitWord(hit.unit, line.qty)}.`);
      } else if (said.qty !== null && (asQty || (kept && (price !== null || numbersOf(rest, hit.description).length > 1 || /\d\s+[a-z]+s\b/.test(rest))))) qty = said.qty;
      if (price === null && !asQty) {
        // "cement 18": the number left once the quantity is taken.
        const nums = numbersOf(rest, hit.description);
        const drop = qty ?? (said.unit && !kept ? said.qty : null);
        if (drop !== null) nums.splice(nums.indexOf(drop), 1);
        price = nums.length ? nums[nums.length - 1] : null;
      } else if (price !== null && qty === null && said.qty !== null && !said.unit && said.qty !== line.qty) {
        notes.push(`The quantity stays ${qtyFmt(line.qty)} ${unitWord(hit.unit, line.qty)}. To change it, say "make ${shortName(hit.description)} ${qtyFmt(said.qty)}".`);
      }
      if (qty !== null && hits.length === 1) {
        if (qty > hit.qty + 1e-9) notes.push(`Only ${qtyFmt(hit.qty)} ${unitWord(hit.unit, hit.qty)} of ${hit.description} ${hit.qty === 1 ? "is" : "are"} approved, so the LPO keeps ${qtyFmt(line.qty)}.`);
        else if (qty > 0 && qty !== line.qty) { notes.push(`Quantity of ${hit.description} changed from ${qtyFmt(line.qty)} to ${qtyFmt(qty)} ${unitWord(hit.unit, qty)}.`); line.qty = qty; }
      } else if (qty !== null && hits.length > 1) notes.push(`${hit.description} is on this LPO ${hits.length} times, so I kept the quantities. Change them on the LPO page.`);
      // "change cement to 20" is read as the price: say so, in case the quantity was meant.
      if (price !== null && price > 0 && line.unit_price && line.unit_price !== price) notes.push(`Price of ${hit.description} changed from AED ${money(line.unit_price)} to AED ${money(price)}.${/\b(change|reduce|increase|only)\b/.test(p) ? ` For the quantity, say "make ${shortName(hit.description)} ${qtyFmt(price)}".` : ""}`);
      if (price !== null && price > 0) { line.unit_price = price; priced.add(hit.id); }
    }
  }
  // "Same price as last time" / "last prices".
  if (/\b(same (price|rate)s?|last (price|rate|time)s?|previous (price|rate)s?|old (price|rate)s?)\b/.test(t)) {
    for (const l of d.lines) { const pl = lineOf(data, l.request_line_id); if (!l.unit_price && pl?.last_price) { l.unit_price = pl.last_price; priced.add(l.request_line_id); } }
  }
  // Only prices were said ("18", "18 and 2.5"): they go to the items still without a price, in order.
  const bare = t.replace(/\b(aed|dhs?|dirhams?|each|per|piece|bag|only)\b/g, " ").trim();
  if (!priced.size && !unsure && /^\s*\d+(?:\.\d+)?(?:\s*(?:,|and|&|\s)\s*\d+(?:\.\d+)?)*\s*$/.test(bare) && d.lines.length) {
    const vals = (bare.match(/\d+(?:\.\d+)?/g) || []).map(Number);
    const open = d.lines.filter((l) => !l.unit_price);
    if (vals.length === open.length || vals.length === 1) open.forEach((l, i) => { const v = vals[Math.min(i, vals.length - 1)]; if (v > 0) l.unit_price = v; });
  }
  // "All at 18" / "18 each for all".
  const allAt = /\ball\b[^0-9]*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)[^0-9]*\bfor all\b/.exec(t);
  if (allAt) for (const l of d.lines) if (!l.unit_price) l.unit_price = Number(allAt[1] || allAt[2]);

  return next(data, d, notes);
}

/** What to say next: everything still missing in one message, or the LPO read back to confirm. */
function next(data: LpoData, d: LpoDraft, notes: string[]): Turn<LpoDraft> {
  const lead = notes.length ? `${notes.join("\n")}\n` : "";
  if (!d.lines.length) {
    return { reply: `${lead}Which request is this LPO for?\n${requestList(data)}\nSay the number, or the items and the supplier, like "cement 18 from Al Noor".`,
      draft: { ...d, ask: "request", options: data.requests.slice(0, 8).map((r) => r.id) } };
  }
  const unpriced = d.lines.filter((l) => !l.unit_price).map((l) => lineOf(data, l.request_line_id)!).filter(Boolean);
  const want: string[] = [];
  if (!d.supplier_id) want.push("the supplier");
  for (const l of unpriced) want.push(`the price of ${l.description} (${qtyFmt(l.qty)} ${unitWord(l.unit, l.qty)}${l.last_price ? `; last time AED ${money(l.last_price)}${l.last_supplier ? ` from ${l.last_supplier}` : ""}` : ""})`);
  if (want.length === 1 && !d.supplier_id) return { reply: `${lead}Which supplier is it from?`, draft: { ...d, ask: "supplier", options: null } };
  if (want.length) {
    const short = unpriced.length ? (unpriced[0].description.toLowerCase().split(/\s+/).find((w) => /^[a-z]{3,}$/.test(w)) || "cement") : "";
    const tip = unpriced.length ? `\nSay the prices like "${short} ${unpriced[0].last_price ? money(unpriced[0].last_price).replace(/,/g, "") : "18"}"${unpriced.some((l) => l.last_price) ? ', or "same prices as last time"' : ""}.` : "";
    return { reply: `${lead}Please tell me:\n${want.map((w) => `- ${w}`).join("\n")}${tip}`, draft: { ...d, ask: d.supplier_id ? "price" : "supplier", options: null } };
  }
  const sup = data.suppliers.find((s) => s.id === d.supplier_id)!;
  const req = data.requests.find((r) => r.site_id === d.site_id)!;
  const reqs = [...new Set(d.lines.map((l) => lineOf(data, l.request_line_id)!.req.number))];
  const tot = lpoTotals(data, d);
  const lines = d.lines.map((l, i) => {
    const pl = lineOf(data, l.request_line_id)!;
    return `${i + 1}. ${qtyFmt(l.qty)} ${unitWord(pl.unit, l.qty)} of ${pl.description} × AED ${money(l.unit_price!)} = AED ${money(l.qty * l.unit_price!)}`;
  });
  const reply = [
    `${lead}Please check the LPO:`,
    `Supplier: ${sup.name}`,
    `For: ${reqs.join(", ")} · ${req.site} (${req.store})`,
    ...lines,
    `Subtotal AED ${money(tot.sub)} · VAT ${data.vat}% AED ${money(tot.vat)}`,
    `Total AED ${money(tot.grand)}`,
    d.delivery_date ? `Delivery: ${whenText(d.delivery_date)}` : "Delivery date: not set (you can add it on the LPO).",
    d.payment_terms ? `Payment: ${d.payment_terms}` : "",
    "Say yes to save it as a draft LPO, or press the button below. You check it on the LPO page and send it to the supplier from there.",
    `To change a price, say it, like "${(lineOf(data, d.lines[0].request_line_id)!.description.toLowerCase().split(/\s+/).find((w) => /^[a-z]{3,}$/.test(w)) || "cement")} ${money(d.lines[0].unit_price!).replace(/,/g, "")}".${d.lines.length > 1 ? ` To take an item off, say "remove ${d.lines.length}".` : ""}`,
  ].filter(Boolean).join("\n");
  return { reply, draft: { ...d, ask: "ready", options: null } };
}

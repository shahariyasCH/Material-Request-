// The built-in chat helper: understands short English sentences (typed or from voice typing) without any
// outside service. It matches words against the company's own items, sites, stores and LPOs, fills in a
// draft, and asks for one missing thing at a time. Nothing leaves the server and nothing is saved here:
// Confirm saves through lib/assistant-save.ts with the normal rules.
import { UNITS, qtyFmt } from "@/lib/shared";
import { now, today } from "@/lib/time";
import type { ReceiveData, ReceiveDraft, RequestData, RequestDraft, StockData, StockDraft } from "@/lib/assistant";

// ---------------------------------------------------------------- words

const NUM_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, dozen: 12,
};

/** "twenty five" → "25", "two hundred and fifty" → "250", "a hundred" → "100". */
export function numberWords(t: string): string {
  const w = t.split(/\s+/);
  const out: string[] = [];
  let total = 0, cur = 0, inNum = false;
  const flush = () => { if (inNum) out.push(String(total + cur)); total = 0; cur = 0; inNum = false; };
  for (let i = 0; i < w.length; i++) {
    const x = w[i];
    if (x in NUM_WORDS) { cur += NUM_WORDS[x]; inNum = true; continue; }
    if ((x === "hundred" || x === "thousand") && (inNum || ((w[i - 1] === "a" || w[i - 1] === "an") && out.length && /^(a|an)$/.test(out[out.length - 1])))) {
      if (!inNum) { out.pop(); cur = 1; inNum = true; }
      if (x === "hundred") cur = (cur || 1) * 100; else { total += (cur || 1) * 1000; cur = 0; }
      continue;
    }
    if (x === "and" && inNum && w[i + 1] in NUM_WORDS) continue;
    flush();
    out.push(x);
  }
  flush();
  return out.join(" ");
}

/** Common voice-typing slips and site words, to the word on the item list. */
const ALIASES: Record<string, string> = {
  semen: "cement", siment: "cement", cimant: "cement", cemant: "cement", simon: "cement", seament: "cement",
  helment: "helmet", helmets: "helmet", hellmet: "helmet", glove: "gloves", gloves: "gloves", blok: "block", bloc: "block", blocks: "block",
  rebar: "steel", bar: "steel", bars: "steel", plywood: "plywood", ply: "plywood", sand: "sand", nail: "nails", nails: "nails",
  wheelbarrow: "wheel barrow", barrow: "barrow", scaffold: "scaffolding", scafolding: "scaffolding", hose: "hose", vest: "vest",
  shoes: "shoes", shoe: "shoes", boots: "shoes", cone: "cone", cones: "cone", wire: "wire", wires: "wire", cable: "wire",
};

export const UNIT_WORDS: Record<string, string> = {
  bag: "bag", bags: "bag", bg: "bag", pc: "pcs", pcs: "pcs", piece: "pcs", pieces: "pcs", nos: "pcs", numbers: "pcs", units: "pcs", unit: "pcs", each: "pcs",
  roll: "roll", rolls: "roll", role: "roll", roles: "roll", ton: "ton", tons: "ton", tonne: "ton", tonnes: "ton", kg: "kg", kgs: "kg", kilo: "kg",
  kilos: "kg", kilogram: "kg", kilograms: "kg", meter: "m", meters: "m", metre: "m", metres: "m", mtr: "m", mtrs: "m", sqm: "m²", cbm: "m³",
  ltr: "ltr", litre: "ltr", liter: "ltr", litres: "ltr", liters: "ltr", set: "set", sets: "set", box: "box", boxes: "box", pail: "pail", pails: "pail",
  bucket: "pail", buckets: "pail", drum: "drum", drums: "drum", sheet: "sheet", sheets: "sheet", length: "length", lengths: "length", pair: "pair",
  pairs: "pair", lot: "lot", lots: "lot",
};
/** Sizes are part of an item's name (8 mm steel), never a quantity. */
const SIZE_WORDS = new Set(["mm", "cm", "inch", "inches", "ft", "feet", "foot", "w", "watt", "v", "volt", "mpa"]);
const FILLER = new Set([
  "i", "im", "we", "need", "needs", "needed", "want", "wanted", "please", "pls", "plz", "send", "bring", "give", "get", "me", "us", "our", "for", "of",
  "the", "a", "an", "some", "more", "also", "and", "plus", "to", "by", "before", "on", "at", "in", "with", "about", "around", "approx", "request",
  "order", "require", "required", "urgently", "urgent", "asap", "site", "kindly", "hello", "hi", "hey", "sir", "can", "you", "will", "would", "like",
  "it", "is", "are", "there", "this", "that", "these", "those", "have", "has", "qty", "quantity", "total", "new", "few", "another", "add", "put",
  "my", "your", "be", "should", "want", "ok", "okay", "yes", "thanks", "thank", "material", "materials", "item", "items", "nd", "st", "rd", "th",
  "next", "week", "do", "does", "we've", "got", "much", "many", "how", "what", "store", "now", "make", "change", "set", "just", "only", "all",
]);

/** Lower case, numbers as digits, sizes split from numbers ("8mm" → "8 mm"), inch marks spelled out. */
export function norm(text: string): string {
  let t = ` ${String(text || "").toLowerCase()} `
    .replace(/[’'`]/g, "")
    .replace(/a\.m\./g, "am").replace(/p\.m\./g, "pm")
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/\b(\d+)(o+)\b/g, (_m, n: string, o: string) => n + "0".repeat(o.length)) // "2o" typed for 20
    .replace(/(\d)\s*["”“]/g, "$1 inch ").replace(/["”“]/g, " ")
    .replace(/(\d)([a-z²³])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/\binches\b/g, "inch").replace(/\bsquare (meters?|metres?)\b/g, "sqm").replace(/\bcubic (meters?|metres?)\b/g, "cbm")
    .replace(/[()!?]/g, " ");
  t = numberWords(t.replace(/\s+/g, " ").trim());
  return t;
}

const stem = (w: string) => (ALIASES[w] || w).replace(/ies$/, "y").replace(/(ss)$/, "ss").replace(/([^s])es$/, "$1").replace(/([^s])s$/, "$1");
function lev(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** Same word allowing plurals, voice-typing slips and one wrong letter in longer words. */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const A = stem(a), B = stem(b);
  if (A === B) return true;
  if (/^\d/.test(A) || /^\d/.test(B)) return false;
  if (A.length >= 5 && B.length >= 5 && (A.startsWith(B) || B.startsWith(A))) return true;
  if (A.length >= 5 && B.length >= 5 && lev(A, B) <= 1) return true;
  if (A.length >= 7 && B.length >= 7 && lev(A, B) <= 2) return true;
  return false;
}
const words = (t: string) => t.split(/[^a-z0-9.²³]+/).filter(Boolean);

// ---------------------------------------------------------------- matching things on the lists

/** The best item(s) for these words: one clear winner, or a short list to choose from, or nothing. */
export function matchName<T extends { name: string }>(toks: string[], list: T[]): { best: T | null; ties: T[] } {
  const said = toks.filter((t) => !FILLER.has(t) && !(t in UNIT_WORDS) && t.length > 1 || /^\d/.test(t));
  const saidWords = said.filter((t) => !/^\d/.test(t));
  // Numbers said as a size ("8 mm", "12 m", "10 inch"); other numbers are quantities.
  const sizesSaid = toks.filter((t, i) => /^\d/.test(t) && (SIZE_WORDS.has(toks[i + 1]) || toks[i + 1] === "m"));
  if (!saidWords.length) return { best: null, ties: [] };
  const scored: { it: T; score: number; full: boolean; hits: number }[] = [];
  for (const it of list) {
    const nameToks = words(norm(it.name)).filter((t) => !FILLER.has(t) && (t.length > 1 || /^\d/.test(t)));
    const nameWords = nameToks.filter((t) => !/^\d/.test(t) && !SIZE_WORDS.has(t) && !(t in UNIT_WORDS));
    if (!nameWords.length) continue;
    const hitWords = nameWords.filter((n) => saidWords.some((s) => sameWord(s, n))).length;
    if (!hitWords) continue;
    const nums = nameToks.filter((t) => /^\d/.test(t));
    const hitNums = nums.filter((n) => said.includes(n)).length;
    // Words of the name that were said, plus sizes that match, minus a size said that this item does not have.
    const wrongSize = sizesSaid.length > 0 && !sizesSaid.some((n) => nums.includes(n));
    const score = hitWords / nameWords.length + hitNums * 0.6 - (nums.length && wrongSize ? 0.3 : 0);
    scored.push({ it, score, full: hitWords === nameWords.length, hits: hitWords });
  }
  if (!scored.length) return { best: null, ties: [] };
  scored.sort((a, b) => b.score - a.score || b.hits - a.hits || a.it.name.length - b.it.name.length);
  const top = scored[0];
  if (top.score < 0.45) return { best: null, ties: [] };
  const close = scored.filter((s) => top.score - s.score < 0.05);
  // Two names fully said ("white cement" also says "cement"): the one with more of its words wins.
  if (close.length > 1 && !(top.full && !close[1].full) && !(top.full && close[1].full && top.hits > close[1].hits)) return { best: null, ties: close.slice(0, 5).map((s) => s.it) };
  return { best: top.it, ties: [] };
}

// ---------------------------------------------------------------- dates and times (Dubai)

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const pad = (n: number) => String(n).padStart(2, "0");
function addDays(iso: string, n: number) { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function realDate(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
}
/** A day and month: this year, or next year when it has passed. */
function dayMonth(d: number, m: number, y: number | undefined, base: string) {
  const yy = y ? (y < 100 ? 2000 + y : y) : Number(base.slice(0, 4));
  const iso = realDate(yy, m, d);
  if (!iso) return null;
  return !y && iso < base ? realDate(yy + 1, m, d) : iso;
}
const monthNo = (w: string) => { const i = MONTHS.indexOf(w.slice(0, 3)); return i < 0 ? 0 : i + 1; };
const MONTH_RE = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";

export type When = { date: string | null; time: string | null; rest: string };

/** Takes dates and times out of the text ("tomorrow 8 am", "friday morning", "27 dec", "asap"). */
export function takeWhen(t0: string, nowIso = now()): When {
  let t = ` ${t0} `;
  let date: string | null = null;
  let time: string | null = null;
  const base = nowIso.slice(0, 10);
  const cut = (re: RegExp, f: (m: RegExpExecArray) => void) => { const m = re.exec(t); if (m) { f(m); t = t.slice(0, m.index) + " " + t.slice(m.index + m[0].length); return true; } return false; };
  cut(/\b(asap|urgent(?:ly)?|immediately|right now|as soon as possible|emergency)\b/, () => {
    const h = Number(nowIso.slice(11, 13)) + 2;
    if (h > 21) { date = addDays(base, 1); time = "08:00"; } else { date = base; time = `${pad(h)}:00`; }
  });
  // "time 10", "time is 2 pm", "timing 9:30"
  cut(/\b(?:time|timing)\s*(?:is|at|by|:)?\s*(\d{1,2})(?:\s*[:.]\s*(\d{2}))?\s*(am|pm)?(?!\s*(?:days?|bags?|pcs|pieces?))\b/, (m) => { time = clock(+m[1], m[2] ? +m[2] : 0, m[3]); });
  // "this morning", "today evening": today, even when that time has gone (it is asked again).
  cut(/\b(?:this|today|todays)\s+(morning|afternoon|evening)\b/, (m) => { date = base; time = m[1] === "morning" ? "08:00" : m[1] === "afternoon" ? "14:00" : "17:00"; });
  cut(/\b(\d{4})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})\b/, (m) => { date = realDate(+m[1], +m[2], +m[3]); });
  cut(new RegExp(`\\b(\\d{1,2})\\s*(?:st|nd|rd|th)?\\s*(?:of\\s+)?${MONTH_RE}(?:\\s+(\\d{4}))?\\b`), (m) => { date = dayMonth(+m[1], monthNo(m[2]), m[3] ? +m[3] : undefined, base); });
  cut(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?!\\d)\\s*(?:st|nd|rd|th)?(?:\\s+(\\d{4}))?\\b`), (m) => { date = dayMonth(+m[2], monthNo(m[1]), m[3] ? +m[3] : undefined, base); });
  cut(/\b(\d{1,2})\s*\/\s*(\d{1,2})(?:\s*\/\s*(\d{2,4}))?\b/, (m) => { date = dayMonth(+m[1], +m[2], m[3] ? +m[3] : undefined, base); });
  cut(/\bday after (?:tomorrow|tomorow|tommorow|tommorrow)\b/, () => { date = addDays(base, 2); });
  cut(/\b(tomorrow|tomorow|tommorow|tommorrow|tomarrow|tommarow|tomoro|tmrw|tmr)\b/, () => { date = addDays(base, 1); });
  cut(/\btonight\b/, () => { date = base; time = "19:00"; });
  cut(/\btoday\b/, () => { date = base; });
  cut(/\bin (\d{1,2}) days?\b/, (m) => { date = addDays(base, +m[1]); });
  cut(/\b(next|this|coming)?\s*(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|sday|urday|rsday)?\b/, (m) => {
    const want = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(m[2].slice(0, 3));
    const dow = new Date(`${base}T12:00:00Z`).getUTCDay();
    let n = (want - dow + 7) % 7;
    if (m[1] === "next" && n === 0) n = 7;
    date = addDays(base, n);
  });
  cut(/\b(\d{1,2})\s*[:.]\s*(\d{2})\s*(am|pm)\b/, (m) => { time = clock(+m[1], +m[2], m[3]); });
  cut(/\b(\d{1,2})\s*:\s*(\d{2})\b/, (m) => { time = clock(+m[1], +m[2]); });
  cut(/\b(\d{1,2})\s*(am|pm)\b/, (m) => { time = clock(+m[1], 0, m[2]); });
  cut(/\b(\d{1,2})\s*o\s*clock\b/, (m) => { time = clock(+m[1], 0); });
  cut(/\b(?:at|by|before|around)\s+(\d{1,2})(?=\s*(?:$|,|\.|morning|evening|afternoon|tomorrow|today|on\b))/, (m) => { time = clock(+m[1], 0); });
  if (!time) {
    cut(/\b(first thing)\b/, () => { time = "07:00"; });
    cut(/\b(morning)\b/, () => { time = "08:00"; });
    cut(/\b(noon|midday|lunch ?time|lunch)\b/, () => { time = "12:00"; });
    cut(/\b(afternoon)\b/, () => { time = "14:00"; });
    cut(/\b(evening)\b/, () => { time = "17:00"; });
  }
  // A time with no day: today if it is still ahead, else tomorrow.
  // (set inside the callbacks above, so TypeScript cannot follow them)
  const tm = time as string | null;
  let dt = date as string | null;
  if (tm && !dt) dt = tm > nowIso.slice(11, 16) ? base : addDays(base, 1);
  return { date: dt, time: tm, rest: t.replace(/\s+/g, " ").trim() };
}
/** Hours with no am/pm follow site hours: 7 to 11 morning, 12 noon, 1 to 6 afternoon. */
function clock(h: number, m: number, ap?: string): string | null {
  if (m > 59) return null;
  if (ap === "pm" && h < 12) h += 12;
  else if (ap === "am" && h === 12) h = 0;
  else if (!ap && h >= 1 && h <= 6) h += 12;
  return h > 23 ? null : `${pad(h)}:${pad(m)}`;
}
/** An expiry or batch date: a full date, or a month and year (the last day of that month). */
export function takeExpiry(t: string): string | null {
  const my = new RegExp(`\\b${MONTH_RE}\\s+(\\d{4})\\b`).exec(t) || /\b(\d{1,2})\s*\/\s*(\d{4})\b/.exec(t);
  if (my) {
    const m = /^\d/.test(my[1]) ? +my[1] : monthNo(my[1]);
    const y = +my[2];
    if (m >= 1 && m <= 12) return new Date(Date.UTC(y, m, 0, 12)).toISOString().slice(0, 10);
  }
  const w = takeWhen(t, `${today()} 00:00:00`);
  return w.date;
}

export function whenText(v: string | null) {
  if (!v) return "";
  const d = new Date(`${v.slice(0, 10)}T12:00:00Z`);
  const day = d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  if (v.length < 16) return day;
  const [h, m] = v.slice(11, 16).split(":").map(Number);
  return `${day}, ${h % 12 || 12}${m ? `:${pad(m)}` : ""} ${h < 12 ? "am" : "pm"}`;
}

// ---------------------------------------------------------------- pieces of a message

/** Splits "20 bags cement, 5 helmets and 2 rolls mesh" into one piece per item. */
export const pieces = (t: string) => t.split(/,|;|\n|\band\b|\balso\b|\bplus\b|&|\bthen\b|\.(?!\d)/).map((s) => s.trim()).filter(Boolean);

/** The quantity and unit in a piece: a number with a counting unit wins; a number with a size (8 mm) is part of the name. */
export function qtyUnit(piece: string): { qty: number | null; unit: string | null } {
  const w = words(piece);
  let best: { qty: number; unit: string | null; rank: number } | null = null;
  for (let i = 0; i < w.length; i++) {
    if (!/^\d+(\.\d+)?$/.test(w[i])) continue;
    const next = w[i + 1] || "";
    if (SIZE_WORDS.has(next)) continue;
    const unit = UNIT_WORDS[next] || UNIT_WORDS[w[i + 2] || ""] && (w[i + 1] && FILLER.has(w[i + 1]) ? UNIT_WORDS[w[i + 2]] : null) || null;
    // "50 kg cement" says the bag size when another number counts the bags.
    const rank = unit && unit !== "kg" ? 3 : unit ? 2 : 1;
    if (!best || rank > best.rank) best = { qty: Number(w[i]), unit, rank };
  }
  if (!best) {
    const a = /\b(a|an|one)\s+([a-z]+)/.exec(piece);
    if (a) return { qty: 1, unit: UNIT_WORDS[a[2]] || null };
    return { qty: null, unit: w.map((x) => UNIT_WORDS[x]).find(Boolean) || null };
  }
  return { qty: best.qty, unit: best.unit };
}

/** Words left after quantities, units, sizes-with-numbers and filler: what the item is called. */
function nameWords(piece: string) {
  return words(piece).filter((x) => !FILLER.has(x) && !(x in UNIT_WORDS) && !/^\d+(\.\d+)?$/.test(x));
}
const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** "1", "first", "number 2", "the second one", "last": a choice from a numbered list. */
export function pickIndex(t: string, n: number): number | null {
  const m = /\b(\d{1,2})\b/.exec(t);
  if (m && +m[1] >= 1 && +m[1] <= n) return +m[1] - 1;
  const ord = ["first", "second", "third", "fourth", "fifth"].findIndex((o) => new RegExp(`\\b${o}\\b`).test(t));
  if (ord >= 0 && ord < n) return ord;
  if (/\blast\b/.test(t)) return n - 1;
  return null;
}

const GREETING = /^\s*(hello|hi|hey|good (morning|afternoon|evening)|salam|assalamualaikum|salaam)\b/;
export const YES = /^(yes|yeah|yep|ok|okay|correct|right|confirm|send|send it|done|thats right|that is right|good|fine|perfect|go ahead|submit)\b/;
const RESTART = /\b(start again|start over|cancel all|clear all|new request|reset|cancel everything|delete everything)\b/;
const REMOVE = /\b(remove|delete|cancel|drop|erase|no need|dont need|do not need|take out|without)\b/;

export type Turn<D> = { reply: string; draft: D };

const SITE_GENERIC = new Set(["site", "project", "store", "school", "the", "main", "yard", "residence", "building", "tower", "villa"]);
/** The one site whose name, code or store has a distinctive word in the text; null when none or several. */
export function matchSite<T extends { id: number; name: string; code?: string; store?: string }>(t: string, sitesList: T[]): T | null {
  const said = words(t);
  const hits = sitesList.filter((s) => {
    const own = words(norm(`${s.name} ${s.code || ""} ${s.store || ""}`));
    const distinct = own.filter((x) => x.length >= 3 && !SITE_GENERIC.has(x));
    // The whole name said ("villa", "main store"), or one of its distinctive words or its code.
    if (words(norm(s.name)).every((x) => said.some((y) => y === x || sameWord(y, x)))) return true;
    return distinct.some((x) => said.some((y) => y === x || (y.length >= 4 && sameWord(y, x))));
  });
  return hits.length === 1 ? hits[0] : null;
}

// ---------------------------------------------------------------- material request
// One question at a time: item → how many → anything else? → site → day → time → check and send.

const NO = /^(no|nope|nah|nothing|no more|nothing else|thats all|that is all|thats it|that is it|finish|finished|done|no thanks|no thank you|enough|only this|only that|only these|not now)\b/;
/** Words that are instructions to the chat, never part of an item's name. */
const NOT_ITEM = new Set(["remove", "delete", "cancel", "drop", "erase", "time", "timing", "date", "day", "when", "yes", "no", "change", "edit", "item",
  "number", "line", "last", "first", "second", "third", "qty", "quantity", "send", "confirm", "submit", "site", "today", "tomorrow", "morning", "evening",
  "afternoon", "night", "am", "pm", "clock", "o", "need", "else", "anything", "nothing", "done", "finish", "thanks", "ok", "okay", "please", "back", "wrong"]);
const PLURAL: Record<string, [string, string]> = {
  bag: ["bag", "bags"], roll: ["roll", "rolls"], set: ["set", "sets"], box: ["box", "boxes"], drum: ["drum", "drums"], sheet: ["sheet", "sheets"],
  length: ["length", "lengths"], pair: ["pair", "pairs"], pail: ["bucket", "buckets"], ton: ["ton", "tons"], lot: ["lot", "lots"], pcs: ["piece", "pieces"],
};
/** "bags", "piece", "kg": the unit as people say it. */
export const unitWord = (unit: string, qty: number | null) => (PLURAL[unit] ? PLURAL[unit][qty === 1 ? 0 : 1] : unit);
/** "30 bags of Cement", "1 piece of Drill machine". */
export const lineText = (l: { qty: number | null; unit: string; description: string }) => `${l.qty ? `${qtyFmt(l.qty)} ` : ""}${unitWord(l.unit, l.qty)} of ${l.description}`;

const freshRequest = (data: RequestData): RequestDraft => ({ site_id: data.sites.length === 1 ? data.sites[0].id : null, required_by: null, delivery_location: null, notes: null, lines: [], ask: null, when_date: null, when_time: null, choose: null, items_done: false });

export function requestTurn(data: RequestData, d: RequestDraft, text: string): Turn<RequestDraft> {
  const draft: RequestDraft = { ...d, lines: d.lines.map((l) => ({ ...l })) };
  const said: string[] = [];
  const prev = draft.ask || "";
  let t = norm(text);
  const yes = YES.test(t);
  const no = NO.test(t);
  if (RESTART.test(t)) return { reply: "OK, starting again. What item do you need?", draft: { ...freshRequest(data), ask: "items" } };

  // Last step: "yes" sends it.
  if (prev === "ready" && yes && !/\d/.test(t)) { draft.ask = "send"; return { reply: "Sending your request now.", draft }; }

  // An answer to "which one do you mean?"
  if (draft.choose) {
    const ch = draft.choose;
    const i = pickIndex(t, ch.options.length);
    const byName = i === null ? matchName(words(t), ch.options.map((name) => ({ name }))).best : null;
    const pick = i !== null ? ch.options[i] : byName?.name;
    draft.choose = null;
    if (pick) { addLine(data, draft, pick, ch.qty, ch.unit, said); t = ""; }
  }

  // Removing an item: "remove cement", "remove 2", "remove the last one", or the answer to "which one should I remove?"
  // While it waits for "which one should I remove?", a change or a new item is not an answer: "change cement to 25", "add 3 helmets".
  const EDIT = /\b(change|changed|make|set|update|edit|add|need|want|increase|reduce|instead)\b|\bto\s+\d/;
  if (prev === "remove" && !REMOVE.test(t) && EDIT.test(t)) draft.ask = null;
  else if (REMOVE.test(t) || prev === "remove") {
    if (!draft.lines.length) return { reply: next(data, draft, ["There is nothing to remove yet."]), draft };
    const rest = t.replace(REMOVE, " ").replace(/\b(item|number|line|no|the|one)\b/g, " ").trim();
    let idx: number | null = null;
    // A name first ("remove 2 bags cement" is cement), then a number in the list, then a quantity.
    const named = nameWords(rest).filter((x) => !NOT_ITEM.has(x));
    if (named.length) {
      const m = matchName(words(rest), draft.lines.map((l) => ({ name: l.description })));
      if (m.best) idx = draft.lines.findIndex((l) => l.description === m.best!.name);
      else if (REMOVE.test(t) && draft.lines.length > 1 && !/\d/.test(rest)) {
        draft.ask = "remove";
        return { reply: `${titleCase(named.join(" "))} is not on this request. Which item should I remove?\n${numbered(draft)}\nSay the number, or carry on.`, draft };
      }
    }
    if (idx === null) idx = pickIndex(rest, draft.lines.length);
    if (idx === null) {
      // "remove 10": the one line with 10 of something.
      const n = /\b(\d+(?:\.\d+)?)\b/.exec(rest);
      const same = n ? draft.lines.filter((l) => l.qty === Number(n[1])) : [];
      if (same.length === 1) idx = draft.lines.indexOf(same[0]);
    }
    if ((idx === null || idx < 0) && !REMOVE.test(t)) { draft.ask = null; idx = -2; } // not an answer: carry on as usual
    else if (idx === null || idx < 0) {
      if (draft.lines.length === 1 && !rest) idx = 0;
      else {
        draft.ask = "remove";
        return { reply: `Which item should I remove?\n${numbered(draft)}\nSay the number.`, draft };
      }
    }
    if (idx !== -2) {
      const gone = draft.lines.splice(idx!, 1)[0];
      said.push(`Removed ${gone.description}.`);
      if (!draft.lines.length) draft.items_done = false;
      return { reply: next(data, draft, said), draft };
    }
  }

  let heard = false; // something in this message was used

  // Dates and times
  const w = takeWhen(t);
  t = w.rest;
  if (w.date) { draft.when_date = w.date; heard = true; }
  if (w.time) { draft.when_time = w.time; heard = true; }
  if (!w.time && prev === "time") {
    const h = /^\s*(\d{1,2})(?:\s*[:.]\s*(\d{2}))?\s*$/.exec(t);
    if (h) { const c = clock(+h[1], h[2] ? +h[2] : 0); if (c) { draft.when_time = c; t = ""; heard = true; } }
  }
  if (!w.date && prev === "date") {
    // "28": that day this month, or next month when it has passed.
    const n = /^\s*(\d{1,2})\s*$/.exec(t);
    if (n) {
      const base = today();
      let iso = realDate(+base.slice(0, 4), +base.slice(5, 7), +n[1]);
      if (iso && iso < base) iso = addMonth(base, +n[1]);
      if (iso) { draft.when_date = iso; t = ""; heard = true; }
    }
  }

  // Site
  if (data.sites.length > 1) {
    const site = matchSite(t, data.sites) || (prev === "site" ? pickSite(t, data.sites) : null);
    if (site) {
      draft.site_id = site.id;
      heard = true;
      for (const x of words(norm(`${site.name} ${site.code} ${site.store}`))) if (!FILLER.has(x)) t = t.replace(new RegExp(`\\b${x}\\b`, "g"), " ");
      if (prev === "site") t = t.replace(/^\s*\d{1,2}\s*$/, "");
    }
  } else if (data.sites.length === 1) draft.site_id = data.sites[0].id;

  // Where on site
  const loc = /\b(?:deliver(?:ed|y)?|drop(?:ped)?)\s+(?:it\s+|them\s+)?(?:to|at|near)\s+(?:the\s+)?([a-z0-9 ]+?)(?=,|\.|$|\band\b)/.exec(t);
  if (loc) { draft.delivery_location = titleCase(loc[1].trim()); t = t.replace(loc[0], " "); heard = true; }

  if (no && !draft.lines.length) return { reply: "You need at least one item. What item do you need?", draft: { ...draft, ask: "items" } };
  if (no && prev === "ready" && !nameWords(t).filter((x) => !NOT_ITEM.has(x)).length) return { reply: 'OK. Say what to change, for example "make cement 30", "remove 1", or a new item.', draft };

  // Items
  let understood = heard || said.length > 0;
  const before = draft.lines.length;
  const saidBefore = said.length;
  const whenSaid = !!(w.date || w.time || (heard && (prev === "time" || prev === "date")));
  for (const p of pieces(t)) {
    const { qty, unit } = qtyUnit(p);
    const nw = nameWords(p).filter((x) => !NOT_ITEM.has(x));
    if (!nw.length) {
      // Just a number: the answer to "how many …?", or a change to the only line.
      if (qty !== null) {
        const idx = prev.startsWith("qty:") ? Number(prev.slice(4)) : draft.lines.length === 1 ? 0 : -1;
        const l = draft.lines[idx];
        if (l) { l.qty = qty; if (unit && UNITS.includes(unit)) l.unit = unit; said.push(`${lineText(l)}.`); understood = true; }
      }
      continue;
    }
    const own = draft.lines.length ? matchName(words(p), draft.lines.map((l) => ({ name: l.description }))).best : null;
    if (own) { addLine(data, draft, own.name, qty, unit, said); understood = true; continue; }
    const m = matchName(words(p), data.items);
    // Items that share a name (the same item in two units) are one choice: the unit said, or the list's own, decides.
    const names = [...new Set(m.ties.map((x) => x.name))];
    if (names.length === 1) { addLine(data, draft, names[0], qty, unit, said); understood = true; continue; }
    if (m.ties.length) { draft.choose = { qty, unit, options: names }; understood = true; continue; }
    if (m.best) { addLine(data, draft, m.best.name, qty, unit, said); understood = true; continue; }
    // Not on the list: keep their words, when they gave a quantity with them.
    if (qty !== null) {
      const name = titleCase(nw.join(" "));
      if (name.length >= 3) { addLine(data, draft, name, qty, unit, said); understood = true; }
    }
  }
  // Only a day or time this time: say what was understood.
  if (whenSaid && said.length === saidBefore && draft.when_date && draft.when_time) said.push(`Needed by ${whenText(`${draft.when_date}T${draft.when_time}`)}.`);

  if (!understood && GREETING.test(norm(text))) { draft.ask = "items"; return { reply: draft.lines.length ? "Hello! What else do you need?" : "Hello! What item do you need?", draft }; }
  if (!understood) said.unshift("Sorry, I did not get that.");
  return { reply: next(data, draft, said), draft };
}

/** The items as a numbered list; with the data, each says what the store has, or that it is not on the item list. */
function numbered(d: RequestDraft, data?: RequestData) {
  const site = data?.sites.find((s) => s.id === d.site_id);
  return d.lines.map((l, i) => {
    const item = data?.items.find((x) => x.name === l.description);
    const free = item && site ? item.free[site.id] || 0 : 0;
    const note = !data ? "" : !item ? " (not on the item list)" : free > 0 ? ` (${site!.store} has ${qtyFmt(free)})` : "";
    return `${i + 1}. ${lineText(l)}${note}`;
  }).join("\n");
}
function addMonth(base: string, day: number) {
  const y = +base.slice(0, 4), m = +base.slice(5, 7);
  return m === 12 ? realDate(y + 1, 1, day) : realDate(y, m + 1, day);
}
/** The answer to "which site?": its number in the list. */
function pickSite<T extends { id: number; name: string }>(t: string, list: T[]): T | null {
  const i = pickIndex(t, list.length);
  return i === null ? null : list[i];
}

function addLine(data: RequestData, draft: RequestDraft, name: string, qty: number | null, unit: string | null, said: string[]) {
  const item = data.items.find((i) => i.name === name);
  const u = unit && UNITS.includes(unit) ? unit : item && UNITS.includes(item.unit) ? item.unit : item ? UNIT_WORDS[item.unit.toLowerCase()] || "pcs" : "pcs";
  const old = draft.lines.find((l) => l.description.toLowerCase() === name.toLowerCase());
  if (old) {
    if (qty !== null) old.qty = qty;
    if (unit) old.unit = u;
    said.push(`${old.qty ? `Changed to ${lineText(old)}.` : ""}`);
    return;
  }
  const line = { description: name, unit: u, qty: qty && qty > 0 ? qty : null, is_tool: item ? item.tool : false, purpose: null };
  draft.lines.push(line);
  const site = data.sites.find((s) => s.id === draft.site_id);
  const free = item && site ? item.free[site.id] || 0 : 0;
  if (line.qty) said.push(`Added ${lineText(line)}${item ? "" : " (not on the item list)"}.${free > 0 ? ` ${site!.store} has ${qtyFmt(free)} ${unitWord(u, free)}.` : ""}`);
  else said.push(`${name}${item ? "" : " (not on the item list)"}.`);
}

/** What was understood, then the one next question. */
function next(data: RequestData, d: RequestDraft, said: string[]): string {
  d.required_by = null;
  // A time already gone today is asked again.
  if (d.when_date && d.when_time && d.when_date === today() && d.when_time <= now().slice(11, 16)) {
    said.push(`${whenText(`${d.when_date}T${d.when_time}`).split(", ")[1]} today has already passed.`);
    d.when_time = null;
  }
  if (d.when_date && d.when_date < today()) { said.push("That day has already passed."); d.when_date = null; }
  d.required_by = d.when_date && d.when_time ? `${d.when_date}T${d.when_time}` : null;
  const head = said.filter(Boolean).join(" ");
  const ask = (key: string, q: string) => { d.ask = key; return `${head ? `${head}\n` : ""}${q}`; };
  const ready = (q: string) => { d.ask = "ready"; const h = said.join(" "); return `${h ? `${h}\n` : ""}${q}`; };
  if (d.choose) return ask("choose", `Which one do you mean?\n${d.choose.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}\nSay the number.`);
  if (!d.lines.length) return ask("items", head.startsWith("Sorry") ? "Say the item and how many, for example: 20 bags of cement." : "What item do you need?");
  // Everything still missing, asked in one message, so one answer can fill it all.
  const noQty = d.lines.flatMap((l, i) => (l.qty ? [] : [i]));
  const need: string[] = [];
  if (noQty.length === 1) { const l = d.lines[noQty[0]]; need.push(`how many ${unitWord(l.unit, null)} of ${l.description}`); }
  else if (noQty.length > 1) need.push(`how many of each: ${noQty.map((i) => `${d.lines[i].description} (${unitWord(d.lines[i].unit, null)})`).join(", ")}`);
  if (!d.site_id) need.push(`which site: ${data.sites.map((s) => s.name).join(" or ")}`);
  if (!d.when_date) need.push("which day and time you need it, for example tomorrow 8 am");
  else if (!d.when_time) need.push(`what time on ${whenText(d.when_date)}, for example 8 am`);
  if (need.length) {
    const key = noQty.length === 1 ? `qty:${noQty[0]}` : noQty.length ? "qtys" : need.length > 1 ? "details" : !d.site_id ? "site" : !d.when_date ? "date" : "time";
    if (need.length > 1) return ask(key, `Please tell me:\n${need.map((n) => `- ${n}`).join("\n")}`);
    if (key === "site") return ask("site", `Which site is it for?\n${data.sites.map((s, i) => `${i + 1}. ${s.name}`).join("\n")}`);
    return ask(key, `${need[0][0].toUpperCase()}${need[0].slice(1)}?`);
  }
  const site = data.sites.find((s) => s.id === d.site_id)!;
  // The summary lists every item, so "Added …" before it would only say it twice.
  const keep = said.filter((s) => s && !/^(Added|Changed to|Needed by) /.test(s) && !d.lines.some((l) => s === `${lineText(l)}.`));
  said.length = 0; said.push(...keep);
  return ready(`Please check your request:\n${numbered(d, data)}\nSite: ${site.name}\nNeeded: ${whenText(d.required_by)}\nSay yes to send it, or press the button below.\nTo add an item, just say it. To remove one, say remove and its number, like "remove 1".`);
}

// ---------------------------------------------------------------- receiving goods

const REJECT_WORDS = /\b(wet|damaged|damage|broken|broke|torn|tear|cracked|crack|leaking|leak|bad|wrong|expired|rejected|reject|returned|return|dented|rusty|rust|crushed|missing seal)\b/;
const ALL_WORDS = /\b(all|everything|full|complete|fully|whole order|every thing)\b/;

export function receiveTurn(data: ReceiveData, d: ReceiveDraft, text: string): Turn<ReceiveDraft> {
  const draft: ReceiveDraft = { ...d, lines: d.lines.map((l) => ({ ...l })) };
  const said: string[] = [];
  let t = norm(text);
  if (!data.pos.length) return { reply: "Nothing is expected at your store right now. Do not unload. Check the LPO number on the delivery note, or call purchasing.", draft };
  if (RESTART.test(t)) return { reply: "OK, starting again. Which delivery has arrived? Tell me the LPO number or the supplier.", draft: { po_id: data.pos.length === 1 ? data.pos[0].id : null, location: null, dn_ref: null, lines: [], ask: null } };
  let understood = false;

  // Which LPO
  let po = data.pos.find((p) => p.id === draft.po_id) || null;
  const pick = (p: ReceiveData["pos"][number]) => { po = p; draft.po_id = p.id; draft.lines = []; understood = true; };
  if (draft.ask === "po_choice" && draft.po_options?.length) {
    const i = pickIndex(t, draft.po_options.length);
    const p = i !== null ? data.pos.find((x) => x.id === draft.po_options![i]) : null;
    if (p) { pick(p); t = t.replace(/\b\d{1,2}\b/, " "); }
  }
  const byNo = data.pos.filter((p) => {
    const no = Number((/(\d+)\s*$/.exec(p.number) || [])[1]);
    if (!no) return false;
    const re = new RegExp(`\\b(?:lpo|po|order|number|no)\\s*(?:no|number)?\\s*0*${no}\\b|\\b0+${no}\\b`);
    return re.test(t) || (draft.ask === "po" && new RegExp(`^\\s*0*${no}\\s*$`).test(t)) || t.includes(p.number.toLowerCase());
  });
  const SUP_SKIP = new Set(["trading", "llc", "building", "materials", "material", "general", "co", "company", "est", "establishment", "fze", "fzco", "and", "the", "contracting", "supplies", "supply", "industries", "group"]);
  const bySup = data.pos.filter((p) => words(norm(p.supplier)).filter((x) => x.length >= 3 && !SUP_SKIP.has(x)).some((x) => words(t).some((s) => s.length >= 3 && sameWord(s, x))));
  const found = byNo.length ? byNo : bySup;
  if (byNo.length) t = t.replace(/\b(?:lpo|po|order|number|no)\s*(?:no|number)?\s*\d+\b|\b0+\d+\b/, " ").replace(/^\s*\d+\s*$/, " ");
  if (found.length === 1 && found[0].id !== draft.po_id) pick(found[0]);
  else if (found.length > 1 && !(po && found.some((p) => p.id === draft.po_id))) {
    draft.po_options = found.slice(0, 5).map((p) => p.id);
    draft.ask = "po_choice";
    return { reply: `There are ${found.length} LPOs that match. ${found.slice(0, 5).map((p, i) => `${i + 1}: ${p.number} from ${p.supplier}`).join(". ")}. Which one? Say the number.`, draft };
  }
  if (!po && data.pos.length === 1) pick(data.pos[0]);
  if (!po) {
    draft.ask = "po";
    const list = data.pos.slice(0, 5).map((p) => `${p.number} from ${p.supplier}`).join(", ");
    return { reply: `Which LPO is this delivery for? Waiting now: ${list}. Tell me the LPO number or the supplier.`, draft };
  }
  const P = po as ReceiveData["pos"][number];
  if (found.some((p) => p.id === P.id)) understood = true;
  const newPo = !d.ask || d.ask === "po" || d.ask === "po_choice" || d.po_id !== P.id;
  if (newPo) said.push(`${P.number} from ${P.supplier}. Still to come: ${P.lines.map((l) => `${qtyFmt(l.rest)} ${l.unit} ${l.description}`).join(", ")}.`);

  // Delivery note number
  const dn = /\b(?:dn|d n|do|delivery note|note)\s*(?:no|number)?\s*[:#-]?\s*([a-z]*\s?\d[\d/-]*)\b/.exec(t);
  if (dn) { draft.dn_ref = dn[1].replace(/\s/g, "").toUpperCase(); t = t.replace(dn[0], " "); understood = true; said.push(`Delivery note ${draft.dn_ref} noted.`); }

  // Where it was put
  t = t.replace(/^\s*(?:no|not)\s+(?:in|at)?\s*[a-z][a-z0-9 ]*?\s*(?:,|\bbut\b|\bits\b|\bit is\b)\s*(?=\S)/, " ");
  t = t.replace(/^\s*(?:note|notes|remark|remarks|ps|please note)\s*[:-]?\s+(?!no\b|number\b|\d)/, " ");
  const locRe = /\b(?:kept|keep|keeping|put|putting|placed|place|stored|store it|unloaded|stacked|left)\s+(?:it|them|all|everything|the goods|it all)?\s*(?:in|at|on|inside|near|beside|under|into)\s+(?:the\s+)?([a-z0-9 ]+?)(?=,|\.|$|\band\b)/;
  // "location JVC store", "change the place to bay 2", "move it to JVC", "not KBC, JVC" (when it asks or reads back).
  const locRe2 = /\b(?:location|place|placed|kept|stored|store location|bay|zone)\s*(?:is|was|should be|to|:|-)?\s*(?:changed?\s*to\s*)?(?:in|at|on)?\s*(?:the\s+)?([a-z0-9][a-z0-9 ]*?)(?=,|\.|$|\band\b)/;
  const locRe3 = /\b(?:change|changed|move|moved|shift|shifted|correct|correction|update|make)\s+(?:the\s+)?(?:location|place|it|them|goods|everything|all)?\s*(?:to|as|at|into|in)\s+(?:the\s+)?([a-z0-9][a-z0-9 ]*?)(?=,|\.|$|\band\b)/;
  const lm = locRe.exec(t) || locRe3.exec(t) || (/\b(location|place|placed|kept|stored|bay|zone)\b/.test(t) && !/\d+\s*(?:pcs|pieces|bags?|nos?|units?)\b/.test(t) ? locRe2.exec(t) : null);
  if (lm && /^(it|them|all|everything|here|there)$/.test(lm[1].trim())) { /* no real place said */ }
  else if (lm) { draft.location = titleCase(lm[1].trim()); t = t.replace(lm[0], " "); understood = true; }
  else {
    const zone = P.zones.find((z) => new RegExp(`\\b${norm(z).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(t));
    if (zone) { draft.location = zone; t = t.replace(norm(zone), " "); understood = true; }
  }

  // Expiry / batch dates
  const askLine = draft.ask?.startsWith("expiry:") ? Number(draft.ask.slice(7)) : 0;
  if (askLine || /\b(expiry|expire|expires|exp|batch|manufactured|mfg|made)\b/.test(t)) {
    const date = takeExpiry(t);
    const target = draft.lines.find((l) => l.po_line_id === askLine) || draft.lines.find((l) => P.lines.find((x) => x.id === l.po_line_id)?.has_expiry && (l.qty || 0) > 0 && !l.expiry_date && !l.batch_date);
    if (date && target) {
      if (/\b(batch|manufactured|mfg|made)\b/.test(t)) target.batch_date = date; else target.expiry_date = date;
      said.push(`Noted the ${target.batch_date === date ? "batch" : "expiry"} date.`);
      understood = true;
      t = "";
    }
  }

  const line = (id: number) => { let l = draft.lines.find((x) => x.po_line_id === id); if (!l) { l = { po_line_id: id, qty: null, rejected: null, reject_reason: null, batch_date: null, expiry_date: null }; draft.lines.push(l); } return l; };

  // "Everything came"
  if (ALL_WORDS.test(t) && !REJECT_WORDS.test(t) && /\b(came|arrived|received|delivered|here|ok|good|fine|got)\b|^\s*(all|everything)\s*$/.test(t)) {
    for (const pl of P.lines) line(pl.id).qty = pl.rest;
    said.push("All items noted as arrived.");
    understood = true;
    t = "";
  }

  // Item by item
  let last: number | null = draft.ask?.startsWith("qty:") || draft.ask?.startsWith("reason:") ? Number(draft.ask.split(":")[1]) : null;
  const touched = new Set<number>();
  const rejected = new Set<number>();
  for (const p of pieces(t)) {
    const { qty } = qtyUnit(p);
    const m = matchName(words(p), P.lines.map((l) => ({ ...l, name: l.description })));
    const pl = m.best ? P.lines.find((x) => x.id === (m.best as any).id)! : (P.lines.length === 1 ? P.lines[0] : last ? P.lines.find((x) => x.id === last) : null);
    const rej = REJECT_WORDS.exec(p);
    if (!pl) continue;
    const l = line(pl.id);
    if (rej) {
      if (qty !== null) l.rejected = qty;
      l.reject_reason = titleCase(rej[1]);
      rejected.add(pl.id);
      // "50 came, 2 wet": the good quantity is what came minus what was turned away.
      if (qty !== null && touched.has(pl.id) && l.qty !== null && l.qty >= qty) l.qty = Math.round((l.qty - qty) * 1e6) / 1e6;
      if (l.qty === null && qty !== null) l.qty = 0;
      understood = true;
    } else if (qty !== null) {
      l.qty = qty;
      touched.add(pl.id);
      understood = true;
    } else if (draft.ask?.startsWith("reason:") && Number(draft.ask.slice(7)) === pl.id && nameWords(p).length) {
      l.reject_reason = titleCase(nameWords(p).join(" "));
      understood = true;
    } else continue;
    last = pl.id;
  }
  if (!understood && draft.ask === "ready" && /^\s*(?:no|nope|nah|not|wrong|not correct|not right|change|edit)\s*$/.test(t)) {
    return { reply: "OK. What should I change? Say a quantity, for example 450 pcs, the place, for example placed at main store bay 2, or the delivery note number.", draft: { ...draft, ask: "ready" } };
  }
  if (!understood && (draft.ask === "location" || (draft.ask === "ready" && /^\s*(?:(?:no|nope|not)\b\s*,?\s*)?(?:(?:its|it is|it was|they are|kept|put)\b\s*)?(?:at|in|to)?\s*\S/.test(t) && /^\s*(?:no|nope|not|its|it is|it was|they are|kept|put|at|in|to)\b/.test(t))) && t.trim() && !/\d/.test(t)) {
    draft.location = titleCase(t.replace(/^\s*(?:(?:no|nope|not)\b\s*,?\s*)?(?:(?:its|it is|it was|they are|kept|put)\b\s*)?/, "").replace(/^\s*(in|at|on|inside|to|the)\s+/g, "").replace(/^\s*the\s+/, "").trim());
    understood = true;
  }
  for (const l of draft.lines) {
    const pl = P.lines.find((x) => x.id === l.po_line_id)!;
    if (touched.has(l.po_line_id) || rejected.has(l.po_line_id)) said.push(`${pl.description}: ${qtyFmt(l.qty || 0)} ${pl.unit} good${l.rejected ? `, ${qtyFmt(l.rejected)} rejected${l.reject_reason ? ` (${l.reject_reason.toLowerCase()})` : ""}` : ""}.`);
  }

  // What next
  const head = said.join(" ");
  const ask = (key: string, q: string) => { draft.ask = key; return { reply: `${head ? `${head} ` : ""}${q}`, draft }; };
  if (!understood && !YES.test(norm(text))) {
    if (draft.ask === "ready") return ask("ready", `Sorry, I did not get that. Say yes to save it, or tell me what to change: a quantity (for example ${qtyFmt(P.lines[0].rest)} ${P.lines[0].unit}), the place (for example "placed at main store bay 2"), or the delivery note number.`);
    if (draft.ask === "location") return ask("location", "Sorry, I did not get that. Where did you put the goods? Just say the place, for example main store bay 2.");
    return ask(draft.ask || "lines", "Sorry, I did not get that. Say how many of each item arrived in good condition, for example 50 bags cement.");
  }
  const counted = draft.lines.filter((l) => (l.qty || 0) > 0 || (l.rejected || 0) > 0);
  const over = draft.lines.find((l) => (l.qty || 0) > P.lines.find((x) => x.id === l.po_line_id)!.rest + 1e-9);
  if (over) { const pl = P.lines.find((x) => x.id === over.po_line_id)!; return ask(`qty:${pl.id}`, `Only ${qtyFmt(pl.rest)} ${pl.unit} ${pl.description} is still to come on this LPO. How many arrived in good condition?`); }
  if (!counted.length) {
    if (P.lines.length === 1) return ask(`qty:${P.lines[0].id}`, `How many ${P.lines[0].unit} of ${P.lines[0].description} arrived in good condition?`);
    return ask("lines", `How much of each arrived in good condition? You can say "everything came" if it is all here.`);
  }
  const noReason = draft.lines.find((l) => (l.rejected || 0) > 0 && !l.reject_reason);
  if (noReason) { const pl = P.lines.find((x) => x.id === noReason.po_line_id)!; return ask(`reason:${pl.id}`, `Why was the ${pl.description} rejected? For example wet, torn or damaged.`); }
  const noDate = draft.lines.find((l) => P.lines.find((x) => x.id === l.po_line_id)!.has_expiry && (l.qty || 0) > 0 && !l.batch_date && !l.expiry_date);
  if (noDate) { const pl = P.lines.find((x) => x.id === noDate.po_line_id)!; return ask(`expiry:${pl.id}`, `What is the expiry date on the ${pl.description}? For example March 2027.`); }
  if (!draft.location) return ask("location", `Where did you put the goods? ${P.zones.length ? `For example ${P.zones.slice(0, 2).join(" or ")}.` : "For example the main store, bay 2."}`);
  draft.ask = "ready";
  const list = counted.map((l) => { const pl = P.lines.find((x) => x.id === l.po_line_id)!; return `${qtyFmt(l.qty || 0)} ${pl.unit} ${pl.description}${l.rejected ? ` (${qtyFmt(l.rejected)} rejected)` : ""}`; }).join(", ");
  return { reply: `${head ? `${head} ` : ""}Delivery on ${P.number}: ${list}, placed at ${draft.location}. Say yes to save it, or press the button below.`, draft };
}

// ---------------------------------------------------------------- stock

const ASK_RE = /\b(how much|how many|do we have|is there|are there|stock of|balance|left|available|in stock|whats the stock|what is the stock|check)\b/;
const LOW_RE = /\b(low|running out|run out|reorder|finish(?:ed|ing)?|short|less stock|empty)\b/;
const MINUS: [RegExp, string][] = [
  [/\b(broke|broken|damaged|damage|cracked)\b/, "Damaged"], [/\b(lost|missing|stolen)\b/, "Lost"], [/\b(used|consumed|use)\b/, "Used on site"],
  [/\b(expired)\b/, "Expired"], [/\b(wasted|waste)\b/, "Wasted"], [/\b(take off|remove|minus|less|reduce|subtract|deduct|gave|given)\b/, ""],
];
const PLUS: [RegExp, string][] = [[/\b(found)\b/, "Found"], [/\b(returned|got back|came back)\b/, "Returned"], [/\b(add|extra|plus|increase)\b/, ""]];

export function stockTurn(data: StockData, d: StockDraft, text: string): Turn<StockDraft> {
  const draft: StockDraft = { ...d };
  const t = norm(text);
  const blank: StockDraft = { kind: null, item_id: null, site_id: null, qty: null, reason: null, ask: null };
  if (RESTART.test(t)) return { reply: "OK. Ask me about stock, or tell me a count or a change.", draft: blank };
  const changeable = data.stores.filter((s) => s.canChange);
  const storeIn = (txt: string) => {
    const w = words(txt).filter((x) => !["store", "site", "project", "school"].includes(x));
    return data.stores.find((s) => words(norm(`${s.store} ${s.name}`)).filter((x) => x.length >= 3 && !["store", "site", "project", "school"].includes(x)).some((x) => w.some((y) => sameWord(y, x)))) || null;
  };
  const m = matchName(words(t), data.items);
  const item = m.best || (draft.item_id ? data.items.find((i) => i.id === draft.item_id) || null : null);
  /** Stores that have ever held this item (a store that never kept it is left out of answers). */
  const kept = (it: StockData["items"][number]) => data.stores.filter((s) => s.id in it.bal);
  const balances = (it: StockData["items"][number]) => {
    const k = kept(it);
    return k.length ? k.map((s) => `${qtyFmt(it.bal[s.id] || 0)} ${it.unit} at ${s.store}`).join(", and ") : "none in any store";
  };

  // "What is running low?"
  if (LOW_RE.test(t) && !m.best && !/\d/.test(t)) {
    const low = data.items.flatMap((i) => kept(i).filter((s) => (i.bal[s.id] || 0) <= i.reorder && i.reorder > 0).map((s) => ({ i, s })));
    if (!low.length) return { reply: "Nothing is at or below its reorder level.", draft: blank };
    return { reply: `${low.length} running low: ${low.slice(0, 6).map(({ i, s }) => `${i.name}, ${qtyFmt(i.bal[s.id] || 0)} ${i.unit} at ${s.store}`).join(". ")}${low.length > 6 ? `, and ${low.length - 6} more` : ""}.`, draft: blank };
  }
  if (m.ties.length) {
    return { reply: `Which item do you mean? ${m.ties.map((x, i) => `${i + 1}: ${x.name}`).join(". ")}. Say the name.`, draft: { ...draft, ask: "item" } };
  }

  const minus = MINUS.find(([re]) => re.test(t));
  const plus = PLUS.find(([re]) => re.test(t));
  const isCount = /\b(count|counted|counting|physically|actual|actually|total is|there are|there is|we have|i have|its|it is|now)\b/.test(t) && !ASK_RE.test(t);
  const { qty } = qtyUnit(t.replace(new RegExp(`\\b${MONTH_RE}\\b`, "g"), " "));

  // A question about stock
  if (item && (ASK_RE.test(t) || (qty === null && !minus && !plus && !isCount && !draft.kind))) {
    const store = storeIn(t);
    const where = store ? `${qtyFmt(item.bal[store.id] || 0)} ${item.unit} at ${store.store}` : balances(item);
    const low = (store ? [store] : kept(item)).filter((s) => item.reorder > 0 && (item.bal[s.id] || 0) <= item.reorder);
    return { reply: `${item.name}: ${where}.${low.length ? ` ${low.map((s) => s.store).join(" and ")} ${low.length > 1 ? "are" : "is"} at or below the reorder level of ${qtyFmt(item.reorder)}.` : ""}`, draft: blank };
  }

  // A change
  if (minus || plus || isCount || draft.kind) {
    if (!draft.kind || minus || plus || isCount) draft.kind = isCount && !minus && !plus ? "count" : "adjust";
    if (item) draft.item_id = item.id;
    const store = storeIn(t);
    if (store && changeable.some((s) => s.id === store.id)) draft.site_id = store.id;
    else if (changeable.length === 1) draft.site_id = changeable[0].id;
    else if (!draft.site_id && item) {
      // Only one of their stores holds this item: that one (shown on the summary to check).
      const holding = changeable.filter((x) => (item.bal[x.id] || 0) > 0);
      if (holding.length === 1) draft.site_id = holding[0].id;
    }
    if (qty !== null) draft.qty = draft.kind === "adjust" ? (minus ? -Math.abs(qty) : Math.abs(qty)) : qty;
    else if (draft.ask === "qty") { const n = /^\s*(\d+(?:\.\d+)?)\s*$/.exec(t); if (n) draft.qty = draft.kind === "adjust" && (d.qty || 0) < 0 ? -Number(n[1]) : Number(n[1]); }
    const reason = (minus && minus[1]) || (plus && plus[1]) || (draft.kind === "count" ? "Stock count" : null);
    if (reason) draft.reason = reason;
    else if (draft.ask === "reason" && nameWords(t).length) draft.reason = titleCase(nameWords(t).join(" "));
    if (!changeable.length) return { reply: "You can look at stock, but not change it. Ask a store keeper or a manager.", draft: blank };
    const it = data.items.find((i) => i.id === draft.item_id);
    const st = data.stores.find((s) => s.id === draft.site_id);
    const ask = (key: string, q: string) => { draft.ask = key; return { reply: q, draft }; };
    if (!it) return ask("item", "Which item is it?");
    if (!st) return ask("store", `Which store: ${changeable.map((s) => s.store).join(", or ")}?`);
    if (draft.qty === null) return ask("qty", draft.kind === "count" ? `How many ${it.unit} of ${it.name} did you count?` : `How many ${it.unit} of ${it.name}?`);
    if (!draft.reason) return ask("reason", "Why? For example damaged, lost, found or used on site.");
    draft.ask = "ready";
    const nowBal = it.bal[st.id] || 0;
    if (draft.kind === "count") return { reply: `Set ${it.name} at ${st.store} to ${qtyFmt(draft.qty)} ${it.unit}. It shows ${qtyFmt(nowBal)} now. Say yes to save it, or press the button below.`, draft };
    return { reply: `${draft.qty < 0 ? "Take off" : "Add"} ${qtyFmt(Math.abs(draft.qty))} ${it.unit} of ${it.name} at ${st.store}, reason ${draft.reason.toLowerCase()}. It will be ${qtyFmt(nowBal + draft.qty)}. Say yes to save it, or press the button below.`, draft };
  }
  if (GREETING.test(t)) return { reply: "Hello! Ask me about stock, like how much cement we have, or tell me a count or a change.", draft: { ...draft, ask: null } };
  return { reply: "Sorry, I did not get that. Ask like \"how much cement do we have?\", or tell me a change like \"I counted 40 bags of cement\".", draft: { ...draft, ask: null } };
}

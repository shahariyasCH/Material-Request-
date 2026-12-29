// The built-in chat helper: understands short English sentences (typed or from voice typing) without any
// outside service. It matches words against the company's own items, sites, stores and LPOs, fills in a
// draft, and asks for one missing thing at a time. Nothing leaves the server and nothing is saved here:
// Confirm saves through lib/assistant-save.ts with the normal rules.
import { UNITS, qtyFmt } from "@/lib/shared";
import { SHOWN, fromAlt, hasAlt, qtyBoth } from "@/lib/units";
import { now, today } from "@/lib/time";
import type { ReceiveData, ReceiveDraft, RequestData, RequestDraft, StockData, StockDraft } from "@/lib/assistant";

// ---------------------------------------------------------------- words

const NUM_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** "twenty five" → "25", "two hundred and fifty" → "250", "a hundred" → "100". */
export function numberWords(t: string): string {
  const w = t.split(/\s+/);
  const out: string[] = [];
  let total = 0, cur = 0, inNum = false;
  const flush = () => { if (inNum) out.push(String(total + cur)); total = 0; cur = 0; inNum = false; };
  for (let i = 0; i < w.length; i++) {
    const x = w[i];
    // "2 dozen", "half a dozen", "2 hundred": times the number before it, not a number of its own.
    const digits = /^(dozens?|hundred|thousand)$/.test(x) && !inNum && /^\d+$/.test(out[out.length - 1] || "") ? Number(out.pop()) : null;
    if (/^dozens?$/.test(x)) {
      if (digits !== null || inNum) cur = (digits ?? cur) * 12;
      else if (/\bhalf( a)?$/.test(out.join(" "))) { if (out.pop() === "a") out.pop(); cur = 6; }
      else cur = 12;
      inNum = true;
      continue;
    }
    if (digits !== null) { cur = digits; inNum = true; }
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
  barrow: "barrow", scaffold: "scaffolding", scafolding: "scaffolding", hose: "hose", vest: "vest",
  shoes: "shoes", shoe: "shoes", boots: "shoes", cone: "cone", cones: "cone", wire: "wire", wires: "wire", cable: "wire",
};

export const UNIT_WORDS: Record<string, string> = {
  bag: "bag", bags: "bag", bg: "bag", pc: "pcs", pcs: "pcs", piece: "pcs", pieces: "pcs", nos: "pcs", numbers: "pcs", units: "pcs", unit: "pcs", each: "pcs",
  roll: "roll", rolls: "roll", role: "roll", roles: "roll", ton: "ton", tons: "ton", tonne: "ton", tonnes: "ton", kg: "kg", kgs: "kg", kilo: "kg",
  kilos: "kg", kilogram: "kg", kilograms: "kg", meter: "m", meters: "m", metre: "m", metres: "m", mtr: "m", mtrs: "m", m: "m", sqm: "m²", cbm: "m³",
  ltr: "ltr", litre: "ltr", liter: "ltr", litres: "ltr", liters: "ltr", set: "set", sets: "set", box: "box", boxes: "box", pail: "pail", pails: "pail",
  bucket: "bucket", buckets: "bucket", yard: "yard", yards: "yard", yd: "yard", drum: "drum", drums: "drum", sheet: "sheet", sheets: "sheet", length: "length", lengths: "length", pair: "pair",
  pairs: "pair", lot: "lot", lots: "lot", wheelbarrow: "wheelbarrow", wheelbarrows: "wheelbarrow",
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

/** Small talk, asides and price words: never a sign that a different item is meant. */
const CHATTER = new Set([
  "good", "fine", "great", "best", "normal", "ordinary", "quality", "type", "brand", "size", "sizes", "thick", "thickness", "dia", "diameter", "option", "fourth", "fifth",
  "but", "so", "actually", "basically", "maybe", "sorry", "wait", "instead", "boss", "bro", "brother", "bhai", "madam", "dear", "guys", "enough", "yesterday", "sharp", "latest",
  "early", "late", "hour", "hours", "hrs", "deliver", "delivered", "delivery", "location", "gate", "increase", "reduce", "update", "correct", "replace", "right", "sure", "were", "was", "not", "dont",
  "price", "prices", "rate", "rates", "cost", "too", "less", "both", "none", "neither", "skip", "leave", "kindly", "per", "aed", "dhs", "dh", "dirham", "dirhams", "vat", "buy", "purchase", "supply", "came", "come", "arrived", "received",
  "ke", "liye", "ka", "ki", "ko", "kal", "subah", "than", "trip", "trips", "times", "aur", "hai", "chahiye", "mujhe", "ji", "haan",
]);

/** Pipe sizes in inches, as people write them. */
const FRACTIONS: Record<string, string> = { "0.125": "1/8", "0.25": "1/4", "0.375": "3/8", "0.5": "1/2", "0.625": "5/8", "0.75": "3/4", "0.875": "7/8" };

/** Lower case, numbers as digits, sizes split from numbers ("8mm" → "8 mm"), inch marks spelled out. */
export function norm(text: string): string {
  let t = ` ${String(text || "").toLowerCase()} `
    .replace(/[’'`]/g, "")
    .replace(/a\.m\./g, "am").replace(/p\.m\./g, "pm")
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/\b(\d+)(o+)\b/g, (_m, n: string, o: string) => n + "0".repeat(o.length)) // "2o" typed for 20
    .replace(/(\d)\s*["”“]/g, "$1 inch ").replace(/["”“]/g, " ")
    .replace(/(\d)\s*m([23²³])(?![\d.])/g, (_m, n: string, p: string) => `${n} ${/[2²]/.test(p) ? "sqm" : "cbm"} `) // "5 m3" of sand
    .replace(/(\d)([a-z²³])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2")
    // "3/4 inch" is a pipe size, not the 3rd of April.
    .replace(/\b(\d)\s*\/\s*(\d)\s*(?:inches|inch)\b/g, (m, a: string, b: string) => (FRACTIONS[String(+a / +b)] ? `${+a / +b} inch` : m))
    // A wheelbarrow is an item, but "3 wheelbarrows of sand" is an amount of sand.
    .replace(/\bwheel\s?barrow(s?)\b(?!\s+(?:of|full of|(?:(?:black|red|white|brown|yellow|dune|washed|crushed|sweet|fine|coarse|plaster)\s+)?(?:sand|gravel|aggregates?|soil|mortar|concrete|rubble|debris))\b)/g, "wheel barrow$1").replace(/\bwheel barrows?(?=\s+(?:of|full of|(?:(?:black|red|white|brown|yellow|dune|washed|crushed|sweet|fine|coarse|plaster)\s+)?(?:sand|gravel|aggregates?|soil|mortar|concrete|rubble|debris))\b)/g, "wheelbarrow")
    .replace(/\binches\b/g, "inch").replace(/\bsquare (meters?|metres?)\b/g, "sqm").replace(/\bcubic (meters?|metres?)\b/g, "cbm")
    .replace(/[()!?]/g, " ");
  t = numberWords(t.replace(/\s+/g, " ").trim());
  return t;
}

/** "boxes" → "box", but "pipes" → "pipe" and "tiles" → "tile". */
const singular = (w: string) => (/..ies$/.test(w) && w.length > 4 ? w.replace(/ies$/, "y") : /(?:ss|x|z|ch|sh)es$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) ? w.slice(0, -1) : w);
const stem = (w: string) => { const s = singular(ALIASES[w] || w); return ALIASES[s] ? singular(ALIASES[s]) : s; };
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
const words = (t: string) => t.split(/[^a-z0-9.²³]+/).map((x) => x.replace(/^\.+|\.+$/g, "")).filter(Boolean);
/** The words of an item's name; kept, since a long item list is read many times for one message. */
const nameToks = new Map<string, string[]>();
function toksOf(name: string): string[] {
  let t = nameToks.get(name);
  if (!t) { if (nameToks.size > 5000) nameToks.clear(); nameToks.set(name, t = words(norm(name))); }
  return t;
}
const isNum = (x: string | undefined) => !!x && /^\d+(\.\d+)?$/.test(x);
/** The number at i is a size ("8 mm", "4 x 8 ft", "size 42"), never a count. */
const isSize = (w: string[], i: number) => isNum(w[i]) && (SIZE_WORDS.has(w[i + 1]) || (w[i + 1] === "x" && isNum(w[i + 2])) || (w[i - 1] === "x" && isNum(w[i - 2])) || w[i - 1] === "size");
/** The number at i is the same number in the same place of an item's name ("50 kg" in "Cement OPC 50kg", "75 primer" in "MC 75 primer"). */
const inName = (w: string[], i: number, name: string[]) => !!w[i + 1] && name.some((n, j) => n === w[i] && !!name[j + 1] && (name[j + 1] === w[i + 1] || (!isNum(w[i + 1]) && sameWord(name[j + 1], w[i + 1]))));

// ---------------------------------------------------------------- matching things on the lists

type Scored<T> = { it: T; score: number; full: boolean; hits: number };
/** The best item(s) for these words: one clear winner, or a short list to choose from, or nothing. */
export function matchName<T extends { name: string }>(toks: string[], list: T[]): { best: T | null; ties: T[] } {
  const { best, ties } = pickTop(rank(toks, list));
  return { best, ties };
}
function rank<T extends { name: string }>(toks: string[], list: T[]): Scored<T>[] {
  const said = toks.filter((t) => !FILLER.has(t) && !(t in UNIT_WORDS) && t.length > 1 || /^\d/.test(t));
  const saidWords = said.filter((t) => !/^\d/.test(t));
  // Numbers said as a size ("8 mm", "12 m", "10 inch"); other numbers are quantities.
  const sizesSaid = toks.filter((t, i) => /^\d/.test(t) && SIZE_WORDS.has(toks[i + 1]));
  // "10 m of cable" is an amount, unless the item's own name has a length in it ("pipe 6m").
  const lengthsSaid = toks.filter((t, i) => /^\d/.test(t) && toks[i + 1] === "m");
  if (!saidWords.length) return [];
  // "8 pieces steel bar" is a count of 8, not the 8 mm bar; one bare number alone is a count too.
  const manyNums = toks.filter((t) => isNum(t)).length > 1;
  const counted = (i: number) => !isSize(toks, i) && (UNIT_WORDS[toks[i + 1]] ? !MEASURES.has(UNIT_WORDS[toks[i + 1]]) : !manyNums);
  const scored: Scored<T>[] = [];
  for (const it of list) {
    const raw = toksOf(it.name);
    const own = raw.filter((t) => !FILLER.has(t) && (t.length > 1 || /^\d/.test(t)));
    const nameWords = own.filter((t) => !/^\d/.test(t) && !SIZE_WORDS.has(t) && !(t in UNIT_WORDS));
    if (!nameWords.length) continue;
    const hitWords = nameWords.filter((n) => saidWords.some((s) => sameWord(s, n))).length;
    if (!hitWords) continue;
    const nums = own.filter((t) => /^\d/.test(t));
    const hitNums = nums.filter((n) => toks.some((t, i) => t === n && (!counted(i) || inName(toks, i, raw)))).length;
    // Words of the name that were said, plus sizes that match, minus a size said that this item does not have.
    const measured = [...sizesSaid, ...(raw.some((n, j) => isNum(n) && raw[j + 1] === "m") ? lengthsSaid : [])];
    const wrongSize = measured.length > 0 && !measured.some((n) => nums.includes(n));
    const score = hitWords / nameWords.length + hitNums * 0.6 - (nums.length && wrongSize ? 0.3 : 0);
    scored.push({ it, score, full: hitWords === nameWords.length, hits: hitWords });
  }
  return scored.sort((a, b) => b.score - a.score || b.hits - a.hits || a.it.name.length - b.it.name.length);
}
function pickTop<T>(scored: Scored<T>[]): { best: T | null; ties: T[]; score: number } {
  const top = scored[0];
  if (!top || top.score < 0.45) return { best: null, ties: [], score: 0 };
  const close = scored.filter((s) => top.score - s.score < 0.05);
  // Two names fully said ("white cement" also says "cement"): the one with more of its words wins.
  if (close.length > 1 && !(top.full && !close[1].full) && !(top.full && close[1].full && top.hits > close[1].hits)) return { best: null, ties: close.slice(0, 5).map((s) => s.it), score: top.score };
  return { best: top.it, ties: [], score: top.score };
}

/** Where the item's name ends: "cement for the wall", "diesel for generator". */
const TAIL = /\s(?:for|because|near|at|in|to|from|so|as)\s.*$/;
const headOf = (p: string) => { const h = p.replace(TAIL, ""); return h !== p && itemWords(h).length ? h : p; };

/**
 * Does this item's name agree with what was said? A size it does not have ("12 mm" for the 8 mm bar), or a word right
 * beside its name that it does not have ("white" for OPC cement), means a different item.
 */
export function fits(name: string, piece: string, ignore?: Set<string>): boolean {
  const w = words(headOf(piece));
  const own = toksOf(name);
  const nums = own.filter((x) => isNum(x));
  if (w.some((x, i) => isNum(x) && SIZE_WORDS.has(w[i + 1]) && !nums.includes(x))) return false;
  // Lengths ("12 m") may also be an amount: only a wrong one when the name has a length and none of them was said.
  const ms = (a: string[]) => a.filter((x, i) => isNum(x) && a[i + 1] === "m");
  if (ms(own).length && ms(w).length && !ms(w).some((x) => ms(own).includes(x))) return false;
  const kind = w.map((x) => /^\d/.test(x) || x === "of" || x in UNIT_WORDS || SIZE_WORDS.has(x) ? "skip"
    : own.some((n) => !/^\d/.test(n) && sameWord(x, n)) ? "hit"
    : FILLER.has(x) || NOT_ITEM.has(x) || CHATTER.has(x) || x.length < 2 || ignore?.has(x) ? "gap" : "extra");
  // A long run of unknown words is talk, not a description.
  for (const dir of [1, -1]) for (let i = 0; i < w.length; i++) if (kind[i] === "hit") {
    let run = 0;
    for (let j = i + dir; kind[j] === "extra" || kind[j] === "skip"; j += dir) if (kind[j] === "extra") run++;
    if (run && run <= 3) return false;
  }
  return true;
}
/** matchName among the items that agree with every word and size said; "near" are the ones that only look like it. */
export function matchFit<T extends { name: string }>(piece: string, list: T[], ignore?: Set<string>): { best: T | null; ties: T[]; near: T[]; score: number } {
  const scored = rank(words(headOf(piece)), list);
  const ok = pickTop(scored.filter((s) => fits(s.it.name, piece, ignore)));
  if (ok.best || ok.ties.length) return { ...ok, near: [] };
  const n = pickTop(scored);
  return { best: null, ties: [], near: n.best ? [n.best] : n.ties, score: 0 };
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
// Whole month names only: "junction", "marble", "apron" and "decking" also begin like a month.
const MONTH_RE = "(jan(?:u?ary)?|feb(?:r?u?ary)?|mar(?:ch)?|apr(?:il|l)?|may|june?|july?|aug(?:ust)?|sept?(?:e?mber)?|oct(?:o?ber)?|nov(?:e?mber)?|dec(?:e?mber)?)";
/** A day and month in the text ("28 dec", "jan 5"), for the other chats. */
export const DAY_MONTH = new RegExp(`\\b\\d{1,2}\\s*(?:st|nd|rd|th)?\\s*(?:of\\s+)?${MONTH_RE}\\b|\\b${MONTH_RE}\\s+\\d{1,2}(?!\\d)`);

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
  cut(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?!\\d)(?!\\s*(?:bags?|pcs|pieces?|nos|rolls?|sheets?|sets?|box(?:es)?|kgs?|tons?)\\b)\\s*(?:st|nd|rd|th)?(?:\\s+(\\d{4}))?\\b`), (m) => { date = dayMonth(+m[2], monthNo(m[1]), m[3] ? +m[3] : undefined, base); });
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
export const pieces = (t: string) => t.split(/,|;|\n|\+|\bbut\b|\band\b|\balso\b|\bplus\b|&|\bthen\b|\.(?!\d)/).map((s) => s.trim()).filter(Boolean);

/** Units that also say a size ("50 kg" bag, "6 m" pipe). */
const MEASURES = new Set(["kg", "ltr", "m", "m²", "m³", "ton"]);
/** The unit after the number at i: "20 bags", "20 more bags" (not "20 for the yard"). */
const unitAfter = (w: string[], i: number) => UNIT_WORDS[w[i + 1]] || (FILLER.has(w[i + 1]) && !/^(for|to|at|in|on|by|and)$/.test(w[i + 1]) ? UNIT_WORDS[w[i + 2]] : null) || null;

/** The quantity and unit in a piece: a number with a counting unit wins; a number with a size (8 mm) is part of the name. */
export function qtyUnit(piece: string): { qty: number | null; unit: string | null } {
  const w = words(piece);
  let best: { qty: number; unit: string | null; rank: number } | null = null;
  // "10 pipes 6 m", "20 white cement 40 kg": the count comes first, the measure after it is the size.
  let counted = false;
  for (let i = 0; i < w.length; i++) {
    if (!/^\d+(\.\d+)?$/.test(w[i])) continue;
    if (isSize(w, i)) continue;
    const unit = unitAfter(w, i);
    // "50 kg cement" says the bag size when another number counts the bags.
    if (!unit) counted = true;
    if (unit && MEASURES.has(unit) && counted && itemWords(w.slice(0, i).join(" ")).length) continue;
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

/** The store's own unit as one the form offers ("bags" → "bag"); null when it is something else. */
export const knownUnit = (u: string) => (UNITS.includes(u) ? u : UNIT_WORDS[String(u).trim().toLowerCase()] || null);
/** The unit to use when it is one the item is kept in (people say pail and bucket for the same thing); null when it is not. */
export const keptUnit = (said: string, units: string[]) => (units.includes(said) ? said : /^(pail|bucket)$/.test(said) ? units.find((u) => u === "pail" || u === "bucket") ?? null : null);
/** The units the store keeps this item in; empty when it is not on the list. */
export const unitsOf = (data: RequestData, name: string) => [...new Set(data.items.filter((i) => sameName(i.name, name)).flatMap((i) => [knownUnit(i.unit), i.alt_unit ? knownUnit(i.alt_unit) : null]).filter((u): u is string => !!u))];
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** How many of this item, and in which unit. Numbers that belong to its name ("Cement OPC 50kg") are not a quantity. */
export function amountFor(piece: string, name: string, units: string[]): { qty: number | null; unit: string | null } {
  const own = words(norm(name));
  // "50 cement at gate 2", "20 cement for block 5": the number before the place is the count.
  const head = piece.replace(/\s(?:for|because|near|at|in|from|so|as)\s.*$/, "");
  if (head !== piece) { const a = amountFor(head, name, units); if (a.qty !== null && /\d/.test(head)) return a; }
  let w = words(piece).filter((x, i, a) => !(isNum(x) && inName(a, i, own)) && !(i > 0 && isNum(a[i - 1]) && x in UNIT_WORDS && inName(a, i - 1, own)));
  // "cement opc 50 18": the bare 50 is the bag size when another number is there.
  const nums = w.filter((x, i) => isNum(x) && !isSize(w, i)).length;
  if (nums > 1) { const i = w.findIndex((x, k) => isNum(x) && own.includes(x) && w.slice(0, k).some((y) => !isNum(y) && own.some((n) => sameWord(n, y))) && !isSize(w, k) && !unitAfter(w, k)); if (i >= 0) w = w.filter((_, k) => k !== i); }
  const cands = w.flatMap((x, i) => (isNum(x) && !isSize(w, i) ? [{ qty: Number(x), unit: unitAfter(w, i) }] : []));
  // "20 cement boxes": a unit said away from its number still counts, when it is not part of the name.
  const loose = w.find((x, i) => x in UNIT_WORDS && !/^(set|each|unit|units|numbers)$/.test(x) && !isNum(w[i - 1]) && !/^(a|for|to|at|in|the)$/.test(w[i - 1] || "") && !own.some((n) => sameWord(n, x)));
  const right = cands.find((c) => c.unit && (!units.length || keptUnit(c.unit, units)));
  const bare = cands.find((c) => !c.unit);
  if (!units.length && cands.length) return qtyUnit(w.join(" "));
  if (right) return right;
  // "100 steel bars", when the store keeps steel in tons: 100 bars are not 100 tons.
  const bars = units.every((u) => u === "ton" || u === "kg") && w.some((x) => /^(bars|rods)$/.test(x));
  if (bare) return { qty: bare.qty, unit: loose ? UNIT_WORDS[loose] : bars ? "pcs" : null };
  if (cands.length) return cands[0];
  return qtyUnit(w.join(" "));
}

/** Words left after quantities, units, sizes-with-numbers and filler: what the item is called. */
function nameWords(piece: string) {
  return words(piece).filter((x) => !FILLER.has(x) && !(x in UNIT_WORDS) && !/^\d+(\.\d+)?$/.test(x));
}
/** The words that name an item: no units, sizes, small talk or chat instructions. */
export const itemWords = (piece: string) => nameWords(piece).filter((x) => x.length > 1 && !NOT_ITEM.has(x) && !CHATTER.has(x) && !SIZE_WORDS.has(x));
/**
 * Voice typing has no commas: "20 bags cement 5 helmets" → "20 bags cement", "5 helmets"; "cement 18 blocks 3" → "cement 18", "blocks 3".
 * names = the items on the list, so a number inside a name is left alone. after = only the second form (a price list).
 */
export function splitRun(piece: string, names: string[], ignore?: Set<string>, after = false): string[] {
  const w = words(piece);
  const own = names.map(toksOf);
  const item = (i: number) => !!w[i] && !ignore?.has(w[i]) && itemWords(w[i]).length > 0;
  const count = (i: number) => isNum(w[i]) && !isSize(w, i) && !own.some((n) => inName(w, i, n));
  const first = w.findIndex((_, i) => item(i)), num = w.findIndex((_, i) => count(i));
  if (first < 0 || num < 0) return [piece];
  let at = -1;
  if (num < first && !after) {
    // The next count that has an item right after it.
    for (let i = first + 1; i < w.length && at < 0; i++) if (count(i)) { let j = i + 1; while (UNIT_WORDS[w[j]] || w[j] === "of") j++; if (item(j) || (j - i > 2 && UNIT_WORDS[w[j - 2]])) at = i; } // or "62 pieces bucket"
  } else if (first < num) {
    let j = num + (UNIT_WORDS[w[num + 1]] ? 2 : 1);
    while (/^(aed|dhs?|dirhams?|each|only|please|pls|sir|need|want|add|more|i|we)$/.test(w[j] || "") || w[j] === "per" || w[j - 1] === "per") j++; // "cement 18 aed blocks 3 aed"
    const later = w.some((_, i) => i > j && count(i));
    if (count(j) || (later && (item(j) || (isNum(w[j]) && isSize(w, j))))) at = j;
  }
  // A word of two letters before the count is part of a name ("10 mc 75 primer").
  if (at < 0 || (!isSize(w, at) && !w.slice(at).some((_, i) => item(at + i))) || !w.slice(0, at).some((x, i) => item(i) && x.length > 2)) return [piece];
  return [w.slice(0, at).join(" "), ...splitRun(w.slice(at).join(" "), names, ignore, after)];
}
const sizesIn = (w: string[]) => w.filter((x, i) => isNum(x) && isSize(w, i));
/** An item in the person's own words, with its sizes: "10 pvc pipes 20 mm" → "Pvc Pipes 20mm". */
export function spokenName(piece: string): string {
  const w = words(headOf(piece));
  // The count itself is left out: the number with a counting unit, else the first that is not a size.
  const plain = w.flatMap((x, i) => (isNum(x) && !isSize(w, i) ? [i] : []));
  const at = plain.find((i) => { const u = unitAfter(w, i); return u && !MEASURES.has(u); }) ?? plain.find((i) => !UNIT_WORDS[w[i + 1]]) ?? plain[0] ?? -1;
  const out: string[] = [];
  for (let i = 0; i < w.length; i++) {
    const x = w[i], after = w[i + 1];
    if (i === at) { if (UNIT_WORDS[after]) i++; continue; }
    if (isNum(x)) {
      if (after === "inch") { out.push(`${FRACTIONS[x] || x} inch`); i++; }
      else if (SIZE_WORDS.has(after) || MEASURES.has(UNIT_WORDS[after])) { out.push(`${x}${after}`); i++; }
      else out.push(x);
    } else if (x === "x" && isNum(w[i - 1]) && isNum(after)) out.push("x");
    // "10 junction boxes", "2 tool sets": the box is part of the name.
    else if (/^(box|set|sheet|roll|drum|bucket|pail)$/.test(UNIT_WORDS[x] || "") && out.length && at >= 0 && at < i - 1 && !out.some((o) => o === x)) out.push(x);
    else if (x.length > 1 && !FILLER.has(x) && !(x in UNIT_WORDS) && !NOT_ITEM.has(x) && !CHATTER.has(x) && !SIZE_WORDS.has(x)) out.push(x);
  }
  return titleCase(out.join(" ").replace(/ x (?=\d)/g, "x")).slice(0, 120).trim();
}
const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** "1", "first", "number 2", "the second one", "last": a choice from a numbered list. */
export function pickIndex(t: string, n: number): number | null {
  // The word first: "the second one" and "the last one" are written "second 1" and "last 1" by now.
  const ord = ["first", "second", "third", "fourth", "fifth"].findIndex((o) => new RegExp(`\\b${o}\\b`).test(t));
  if (ord >= 0 && ord < n) return ord;
  if (/\blast\b/.test(t)) return n - 1;
  const m = /\b(\d{1,2})\b/.exec(t);
  return m && +m[1] >= 1 && +m[1] <= n ? +m[1] - 1 : null;
}

const GREETING = /^\s*(hello|hi|hey|good (morning|afternoon|evening)|salam|assalamualaikum|salaam)\b/;
const YES_WORDS = new Set(["yes", "yeah", "yep", "yup", "ya", "sure", "ok", "okay", "correct", "right", "confirm", "confirmed", "send", "submit", "save", "done", "good", "fine", "perfect", "great", "proceed", "haan", "han", "ha", "ji", "aiwa", "alright", "theek", "thik", "y"]);
const YES_EXTRA = new Set(["please", "pls", "plz", "sir", "madam", "boss", "brother", "bro", "thanks", "thank", "you", "it", "this", "that", "thats", "is", "its", "the", "a", "now", "go", "ahead", "all", "i", "and", "for", "approval",
  "request", "order", "lpo", "draft", "everything", "looks", "look", "very", "me", "do", "am", "hai", "bhej", "bhejo", "kar", "karo"]);
/** A plain yes and nothing else: "ok send it", "yes please". Any other word ("ok remove cement", "send it to Villa") is a change. */
export function saysYes(t: string): boolean {
  const said = norm(t.replace(/👍|👌|✅/gu, " yes "));
  if (/\bright now\b/.test(said)) return false; // that is a time
  const w = said.split(/[^a-z0-9]+/).filter(Boolean);
  return w.every((x) => YES_WORDS.has(x) || YES_EXTRA.has(x)) && (w.some((x) => YES_WORDS.has(x)) || /\bgo ahead\b/.test(said));
}
const RESTART = /\b(start again|start over|cancel all|clear all|new request|reset|cancel everything|delete everything|(?:remove|delete) (?:all|everything)(?: items?)?(?=\s*$))\b/;
const REMOVE = /\b(remove|delete|cancel|drop(?!(?:ped)?\s+(?:it\s+|them\s+)?(?:to|at|near|in)\b)|erase|no need|dont need|do not need|take out|without)\b/;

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
  length: ["length", "lengths"], pair: ["pair", "pairs"], pail: ["pail", "pails"], bucket: ["bucket", "buckets"], yard: ["yard", "yards"], wheelbarrow: ["wheelbarrow", "wheelbarrows"], ton: ["ton", "tons"], lot: ["lot", "lots"], pcs: ["piece", "pieces"],
};
/** "bags", "piece", "kg": the unit as people say it. */
export const unitWord = (unit: string, qty: number | null) => (PLURAL[unit] ? PLURAL[unit][qty === 1 ? 0 : 1] : unit);
/** "30 bags of Cement", "1 piece of Drill machine". */
export const lineText = (l: { qty: number | null; unit: string; description: string }) => `${l.qty ? `${qtyFmt(l.qty)} ` : ""}${unitWord(l.unit, l.qty)} of ${l.description}`;

const freshRequest = (data: RequestData): RequestDraft => ({ site_id: data.sites.length === 1 ? data.sites[0].id : null, required_by: null, delivery_location: null, notes: null, lines: [], ask: null, when_date: null, when_time: null, choose: null, choose_more: null, items_done: false });
/** The most items on one request (the draft keeps no more than this). */
export const MAX_LINES = 30;

type Choice = NonNullable<RequestDraft["choose"]>;
/** One more "which one do you mean?"; when several items are unclear they are asked one after the other. */
function askWhich(draft: RequestDraft, c: Choice) {
  const same = [draft.choose, ...(draft.choose_more || [])].find((x) => x && x.options.join("|") === c.options.join("|"));
  if (same) { if (c.qty !== null) { same.qty = c.qty; same.unit = c.unit; same.more = c.more; } return; }
  if (!draft.choose) draft.choose = c;
  else draft.choose_more = [...(draft.choose_more || []), c];
}
const nextChoice = (draft: RequestDraft) => { const [c, ...more] = draft.choose_more || []; draft.choose = c || null; draft.choose_more = more.length ? more : null; };
/** The answer to "which one do you mean?": a number from the list, a size ("12 mm") or a name ("the white one"). */
function answerChoice(t: string, options: string[], counted = true): number | null {
  const w = words(t);
  const list = options.map((name, i) => ({ name, i }));
  const sizes = sizesIn(w);
  if (!itemWords(t).length) {
    const has = (n: string) => list.filter((o) => words(norm(o.name)).includes(n));
    if (sizes.length) { const hit = has(sizes[0]); return hit.length === 1 ? hit[0].i : null; }
    const i = pickIndex(t, options.length);
    if (i !== null) return i;
    // "12" for the 12 mm one, once the quantity is known. Never the weight of a bag: "50" is 50 bags, not "Cement OPC 50kg".
    const n = w.filter((x) => isNum(x));
    const hit = counted && n.length === 1 ? has(n[0]).filter((o) => sizesIn(toksOf(o.name)).includes(n[0])) : [];
    return hit.length === 1 ? hit[0].i : null;
  }
  return matchFit(t, list).best?.i ?? null;
}
const CHANGE = /\b(make|change|changed|update|edit|increase|reduce|instead|correct|replace)\b/;

export function requestTurn(data: RequestData, d: RequestDraft, text: string): Turn<RequestDraft> {
  const draft: RequestDraft = { ...d, lines: d.lines.map((l) => ({ ...l })) };
  const said: string[] = [];
  const prev = draft.ask || "";
  const open0 = /^qty:(\d+)$/.exec(draft.ask || ""), subject = open0 ? draft.lines[Number(open0[1])]?.description : draft.lines.length === 1 ? draft.lines[0].description : null;
  let t = barrows(norm(text), subject ? data.items.filter((i) => sameName(i.name, subject)) : [], data.items);
  const no = NO.test(t);
  // "increase cement by 5" is 5 more, not 5 o'clock.
  t = t.replace(/\b(increase|raise|reduce|decrease)\b([^,]*?)\bby\s+(\d+(?:\.\d+)?)\b(?!\s*(?:am|pm|o clock))/g, (_m, v: string, x: string, n: string) => (/^(increase|raise)$/.test(v) ? `increase ${x} ${n} more` : `reduce ${x} ${n} less`));
  // "i dont want plywood", "plywood not needed", "no plywood": take it off. With a number it is a change instead.
  if (draft.lines.length && !/\d/.test(t) && pieces(t).length === 1 && !REMOVE.test(t)) {
    const off = /\b(?:(?:i |we )?(?:dont|do not) (?:want|require)|not (?:needed|required|need))\b|^(?:no|not)\b/;
    const rest = t.replace(off, " ").trim();
    if (off.test(t) && itemWords(rest).length && matchFit(rest, draft.lines.map((l) => ({ name: l.description }))).best) t = `remove ${rest}`;
  }
  if (RESTART.test(t)) return { reply: "OK, starting again. What item do you need?", draft: { ...freshRequest(data), ask: "items" } };

  // Last step: a plain "yes" sends it. "ok remove cement" is a change, and the list is read back again.
  if (prev === "ready" && saysYes(t)) { draft.ask = "send"; return { reply: "Sending your request now.", draft }; }

  let heard = false; // something in this message was used

  // An answer to "which one do you mean?"; anything else said is still heard, and the question comes again.
  let early: When | null = null;
  if (draft.choose && !REMOVE.test(t) && !CHANGE.test(t)) {
    const ch = draft.choose;
    const sorry = /^\s*no\s*,?\s*(?=\d)/.test(t); // "no, 50" corrects the quantity
    t = t.replace(/^\s*no\s*,\s*(?=\S)|^\s*no\s+(?=\d)/, "");
    const [first = "", ...others] = pieces(t);
    const w0 = takeWhen(first);
    const i = answerChoice(w0.rest, ch.options, ch.qty !== null && !sorry);
    const narrow = i === null && itemWords(w0.rest).length ? matchFit(w0.rest, ch.options.map((name) => ({ name }))).ties.map((x) => x.name) : [];
    const more = /^\s*(\d+(?:\.\d+)?)\s*([a-z²³]*)\s*$/.exec(w0.rest);
    if (i !== null) {
      const a = itemWords(w0.rest).length ? amountFor(w0.rest, ch.options[i], unitsOf(data, ch.options[i])) : null;
      const use = a && a.qty !== null && (a.unit || a.qty > 1) ? a : ch;
      nextChoice(draft);
      addLine(data, draft, ch.options[i], use.qty, use.unit, said, ch.more || 0);
      early = w0; t = others.join(", "); heard = true;
    } else if (narrow.length && narrow.length < ch.options.length) { // "pvc", when it asked about four pipes
      const a = amountFor(w0.rest, narrow.join(" "), []);
      if (a.qty !== null && a.qty > 1) { ch.qty = a.qty; ch.unit = a.unit; }
      ch.options = narrow;
      early = w0; t = others.join(", "); heard = true;
    } else if (more && (!more[2] || UNIT_WORDS[more[2]])) { // a number past the list is how many
      ch.qty = Number(more[1]); ch.unit = UNIT_WORDS[more[2]] || ch.unit;
      said.push(`OK, ${qtyFmt(ch.qty)}${ch.unit ? ` ${unitWord(ch.unit, ch.qty)}` : ""}.`);
      early = w0; t = others.join(", "); heard = true;
    } else if (/^\s*(?:no|none|neither|skip|nothing|leave)\b/.test(first) && !itemWords(first).length && !/\d/.test(first)) {
      nextChoice(draft);
      said.push("OK, I left it out."); heard = true;
      t = others.join(", ");
      if (!t) return { reply: next(data, draft, said), draft };
    }
  } else if (draft.choose && REMOVE.test(t)) {
    const ps = pieces(t.replace(/\badd\b/g, ", add"));
    const rest = ps.filter((p) => REMOVE.test(p)).join(" ").replace(REMOVE, " ");
    const mine = draft.lines.some((l) => fits(l.description, rest)) && !!matchFit(rest, draft.lines.map((l) => ({ name: l.description }))).best;
    if (!mine && (!itemWords(rest).length || answerChoice(rest, draft.choose.options) !== null || matchFit(rest, draft.choose.options.map((name) => ({ name }))).ties.length)) {
      nextChoice(draft);
      said.push("OK, I left it out."); heard = true;
      t = ps.filter((p) => !REMOVE.test(p)).join(", ");
      if (!t) return { reply: next(data, draft, said), draft };
    }
  }

  // Removing an item: "remove cement", "remove 2", "remove the last one", or the answer to "which one should I remove?"
  // While it waits for "which one should I remove?", a change or a new item is not an answer: "change cement to 25", "add 3 helmets".
  const EDIT = /\b(change|changed|make|set|update|edit|add|need|want|increase|reduce|instead)\b|\bto\s+\d/;
  if (prev === "remove" && !REMOVE.test(t) && EDIT.test(t)) draft.ask = null;
  else if (REMOVE.test(t) || prev === "remove") {
    if (!draft.lines.length) return { reply: next(data, draft, ["There is nothing to remove yet."]), draft };
    const lines = draft.lines.map((l) => ({ name: l.description }));
    const gone = new Set<number>();
    const keep: string[] = []; // the rest of the message: "remove cement and add 5 helmets"
    let removing = false;
    const which = (lead: string) => { draft.ask = "remove"; return { reply: `${lead}Which item should I remove?\n${numbered(draft)}\nSay the number${lead ? ", or carry on" : ""}.`, draft }; };
    for (const [n, p] of pieces(t.replace(/\badd\b/g, ", add")).entries()) {
      const asked = REMOVE.test(p);
      if (!asked && !removing && !(prev === "remove" && n === 0)) { keep.push(p); continue; }
      const rest = p.replace(REMOVE, " ").replace(/\b(item|number|line|no|the)\b/g, " ").trim();
      const named = itemWords(rest);
      // A name first ("remove 2 bags cement" is cement), then a number in the list, then a quantity.
      const m = named.length ? matchFit(rest, lines) : null;
      if (!asked && removing) {
        // "remove cement and plywood": the second one too, unless it is something else.
        const w = takeWhen(p);
        if (EDIT.test(p) || w.date || w.time || (named.length ? /\d/.test(rest) || !m!.best : !/^\s*\d+\s*$/.test(rest))) { keep.push(p); continue; }
      }
      let idx: number | null = m?.best ? lines.indexOf(m.best) : null;
      if (idx === null && named.length && asked) return which(m!.ties.length ? "" : `${spokenName(rest) || titleCase(named.join(" "))} is not on this request. `);
      if (idx === null && !named.length) {
        // "remove the bucket": a unit word that is the name of one item here.
        const thing = words(rest).find((x) => x in UNIT_WORDS);
        const called = thing ? lines.filter((l) => words(norm(l.name)).some((x) => sameWord(x, thing))) : [];
        idx = called.length === 1 ? lines.indexOf(called[0]) : pickIndex(rest, lines.length);
        if (idx === null) {
          // "remove 10": the one line with 10 of something.
          const q = /\b(\d+(?:\.\d+)?)\b/.exec(rest);
          const same = q ? draft.lines.filter((l) => l.qty === Number(q[1])) : [];
          if (same.length === 1) idx = draft.lines.indexOf(same[0]);
          else if (!q && asked && lines.length === 1) idx = 0;
        }
        if (idx === null && asked) return which("");
      }
      if (idx === null) { draft.ask = null; keep.push(p); continue; } // not an answer: carry on as usual
      gone.add(idx);
      removing = true;
    }
    if (gone.size) {
      said.push(`Removed ${[...gone].map((i) => draft.lines[i].description).join(" and ")}.`);
      draft.lines = draft.lines.filter((_, i) => !gone.has(i));
      if (!draft.lines.length) draft.items_done = false;
      heard = true;
      t = keep.join(", ");
      if (!t) return { reply: next(data, draft, said), draft };
    }
  }

  // Dates and times ("good morning" is a greeting, not 8 am)
  const w1 = takeWhen(GREETING.test(t) ? t.replace(/\bgood (morning|afternoon|evening)\b/, " ") : t);
  const w = early && !w1.date && !w1.time ? { ...early, rest: w1.rest } : w1;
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
  if (data.sites.length === 1) draft.site_id = data.sites[0].id;
  if (data.sites.length) {
    const site = matchSite(t, data.sites) || (prev === "site" ? pickSite(t, data.sites) : null);
    if (site) {
      draft.site_id = site.id;
      heard = true;
      for (const x of words(norm(`${site.name} ${site.code} ${site.store}`))) if (!FILLER.has(x)) t = t.replace(new RegExp(`\\b${x}\\b`, "g"), " ");
      if (prev === "site") t = t.replace(/^\s*\d{1,2}\s*$/, "");
    }
  }

  // Where on site
  const loc = /\b(?:deliver(?:ed|y)?|drop(?:ped)?)\s+(?:it\s+|them\s+)?(?:to|at|near)\s+(?:the\s+)?([a-z0-9 ]+?)(?=,|\.|$|\band\b)/.exec(t);
  if (loc) { draft.delivery_location = titleCase(loc[1].trim()); t = t.replace(loc[0], " "); heard = true; }

  if (no && !draft.lines.length && !draft.choose && !heard && !itemWords(t).length) return { reply: "You need at least one item. What item do you need?", draft: { ...draft, ask: "items" } };
  if (prev === "remove" && no && !heard && !itemWords(t).length && !/\d/.test(t)) return { reply: next(data, draft, ["OK, nothing was removed."]), draft };
  if (prev === "ready" && !heard && !itemWords(t).length && !/\d/.test(t)) {
    // "change the site", "change the time": ask for it again.
    const swap = CHANGE.test(t) || no || /^wrong\b/.test(t);
    const site = swap && data.sites.length > 1 && /\b(site|project)\b/.test(t), day = swap && /\b(date|day)\b/.test(t), hour = swap && /\b(time|hour)\b/.test(t);
    if (site) draft.site_id = null;
    if (day) draft.when_date = null;
    if (hour) draft.when_time = null;
    if (site || day || hour) return { reply: next(data, draft, []), draft };
  }
  if ((no || /^(not|wait|stop|wrong|change|edit)\b/.test(t)) && prev === "ready" && !heard && !itemWords(t).length && !/\d/.test(t)) return { reply: 'OK. Say what to change, for example "make cement 30", "remove 1", or a new item.', draft };

  // Items
  let understood = heard || said.length > 0;
  const saidBefore = said.length;
  const whenSaid = !!(w.date || w.time || (heard && (prev === "time" || prev === "date")));
  const known = [...data.items.map((i) => i.name), ...draft.lines.map((l) => l.description)];
  // Site names say where it goes, not which item it is.
  const inNames = new Set(known.flatMap(toksOf));
  const about = new Set(data.sites.flatMap((s) => words(norm(`${s.name} ${s.code} ${s.store}`))).filter((x) => !inNames.has(x)));
  // "make item 2 15", "change number 1 to 30": the item with that number in the list read back.
  if (!draft.choose) t = t.replace(/\b(?:item|number|line)\s+(\d{1,2})\b(\s+to\b)?/g, (m, n: string, to = "") => (draft.lines[+n - 1] ? `${to ? "change " : ""}${norm(draft.lines[+n - 1].description)}${to}` : m));
  const list = pieces(t).flatMap((p) => splitRun(p, known, about));
  const pending = draft.choose; // a "which one?" from before this message
  let change = false, name = "";
  const at: { last: RequestDraft["lines"][number] | null } = { last: null }; // the item this message named last
  const left: string[] = [];
  for (const p0 of list) {
    let p = p0;
    // "make cement 30 and plywood 10" changes both; "… and add 5 helmets" does not.
    change = CHANGE.test(p) || (change && !/\b(add|need|want|another)\b/.test(p));
    let iw = itemWords(p).filter((x) => !about.has(x));
    // "8 mm steel 50 pcs and 12 mm 30 pcs": a size alone is the same thing in another size.
    if (!iw.length && sizesIn(words(p)).length) {
      const from = name || [...draft.lines].reverse().map((l) => norm(l.description)).find((d) => sizesIn(words(d)).length) || "";
      if (from) { p = `${itemWords(from).join(" ")} ${p}`; iw = itemWords(p); }
    }
    if (!iw.length) {
      // Just a number: the answer to "how many …?", or a change to the only line.
      // "20 is too much, make it 10": the number after "make it".
      const to = /\b(?:make|change|changed|update|reduce|increase)\b\s*(?:it\s*|this\s*|that\s*)?(?:to\s*)?(\d.*)$/.exec(p);
      // "change 20 to 30": the line that has 20.
      const fromTo = /\b(\d+(?:\.\d+)?)\s*(?:[a-z²³]+\s+)?to\s+(\d.*)$/.exec(p);
      const was = fromTo ? draft.lines.filter((x) => x.qty === Number(fromTo[1])) : [];
      const { qty, unit } = qtyUnit(fromTo ? fromTo[2] : to ? to[1] : p);
      if (qty === null) continue;
      const open = draft.lines.filter((l) => !l.qty);
      const inUnit = unit ? draft.lines.filter((x) => keptUnit(unit, [x.unit])) : []; // "yes but 30 bags": the one item in bags
      const l = (was.length === 1 ? was[0] : null) || prev.startsWith("qty:") && draft.lines[Number(prev.slice(4))] || (at.last && !at.last.qty ? at.last : null)
        || (prev === "qtys" ? open.find((x) => unit && keptUnit(unit, unitsOf(data, x.description))) || open[0] : null) || (draft.lines.length === 1 ? draft.lines[0] : null) || (inUnit.length === 1 && (prev === "ready" || change) ? inUnit[0] : null);
      // "5 buckets", when nothing is waiting for a number, are buckets.
      // "bucket 40", "40 pieces bucket": the word away from its number is the item itself.
      const pw = words(p), alone = pw.find((x, i) => /^(box|drum|bucket|pail|wheelbarrow)$/.test(UNIT_WORDS[x] || "") && !isNum(pw[i - 1]) && (i > 0 ? x in UNIT_WORDS && pw[i - 1] in UNIT_WORDS : isNum(pw[i + 1])));
      const thing = alone && !prev.startsWith("qty") ? UNIT_WORDS[alone] : unit && /^(box|set|drum|sheet|bucket|pail|roll|length|wheelbarrow)$/.test(unit) && !prev.startsWith("qty") && !(l && keptUnit(unit, unitsOf(data, l.description))) ? unit : null;
      const things = thing ? [...new Set(data.items.filter((i) => words(norm(i.name)).some((x) => UNIT_WORDS[x] === thing)).map((i) => i.name))].slice(0, 5) : [];
      if (things.length === 1) { addLine(data, draft, things[0], qty, null, said); understood = true; }
      else if (things.length) { askWhich(draft, { qty, unit: null, options: things }); understood = true; }
      else if (thing && /^(bucket|pail|drum)$/.test(thing)) { addLine(data, draft, titleCase(unitWord(thing, 1)), qty, null, said); understood = true; }
      else if (l) { addLine(data, draft, l.description, qty, unit, said, moreOrLess(p), change); understood = true; }
      continue;
    }
    name = iw.join(" ");
    // "change hollow blocks to solid blocks": the old line goes, and its quantity stays unless a new one was said.
    let swapped = "";
    const swap = change ? /^(.*?)\s(?:to|with|by)\s(.+)$/.exec(p) : null;
    if (swap && itemWords(swap[1]).length && (itemWords(swap[2]).length || sizesIn(words(swap[2])).length)) {
      const old = matchFit(swap[1], draft.lines.map((l) => ({ name: l.description, l }))).best?.l;
      if (old) {
        const to = itemWords(swap[2]).length ? swap[2] : `${itemWords(swap[1]).join(" ")} ${swap[2]}`;
        swapped = old.description;
        draft.lines = draft.lines.filter((l) => l !== old);
        said.push(`Removed ${old.description}.`);
        p = to; change = false;
        if (qtyUnit(p).qty === null && old.qty) p = `${old.qty} ${p}`;
      }
    }
    const own = matchFit(p, draft.lines.map((l) => ({ name: l.description })), about);
    const cat = matchFit(p, data.items, about);
    // Items that share a name (the same item in two units) are one choice: the unit said, or the list's own, decides.
    const names = cat.best ? [cat.best.name] : [...new Set(cat.ties.map((x) => x.name))];
    const mine = own.best ? draft.lines.find((l) => l.description === own.best!.name)! : null;
    const put = (n: string) => {
      const a = amountFor(p, n, unitsOf(data, n));
      if (pending && draft.choose === pending && pending.options.includes(n)) nextChoice(draft); // "change white cement to 7" answers it too
      addLine(data, draft, n, a.qty, a.unit, said, moreOrLess(p), change);
      at.last = draft.lines.find((l) => sameName(l.description, n)) || null;
    };
    const which = (options: string[], other?: string) => {
      const a = amountFor(p, options.join(" "), [...new Set(options.flatMap((o) => unitsOf(data, o)))]);
      askWhich(draft, { qty: a.qty, unit: a.unit, more: moreOrLess(p), options: [...new Set([...options.slice(0, other ? 4 : 5), ...(other ? [other] : [])])], ...(other ? { other } : {}) });
    };
    understood = true;
    if (mine) {
      // Already on the request, unless the item list has a better match ("solid blocks" is not the hollow blocks line).
      const others = names.filter((n) => !sameName(n, mine.description));
      // "5 more cement" is more of the cement that is already there.
      if (change || !others.length || (moreOrLess(p) && !/\badd\b/.test(p)) || (own.score > cat.score + 0.05)) put(mine.description);
      else if (names.length === 1 && cat.score > own.score + 0.05) put(names[0]);
      else if (names.length > 1 && !mine.qty) put(mine.description);
      else which([mine.description, ...others]);
    } else if (own.ties.length && (change || (!names.length && !cat.near.length))) which(own.ties.map((x) => x.name));
    else if (names.length === 1) put(names[0]);
    else if (names.length) which(names);
    else if (cat.near.length) {
      // It only looks like an item on the list ("white cement" beside OPC cement): never taken for that one without asking.
      const near = [...new Set(cat.near.map((x) => x.name))];
      const said1 = spokenName(p);
      if (!change && near.every((n) => n === swapped || draft.lines.some((l) => l.qty && sameName(l.description, n)))) put(said1);
      else which(near, said1);
    }
    // Not on the list: keep their words, when they gave a quantity with them.
    else if (amountFor(p, "", []).qty !== null && spokenName(p).length >= 3) put(spokenName(p));
    else { understood = heard || said.length > 0 || !!draft.choose; if (iw.length <= 3 && iw.every((x) => x.length > 2)) left.push(spokenName(p)); }
  }
  // An item with no quantity that is not on the list is not lost without a word.
  if (left.length && list.length > 1 && said.length > saidBefore) said.push(`I did not add "${left[0]}". Say how many, for example "10 ${left[0].toLowerCase()}".`);
  // Only a day or time this time: say what was understood.
  if (whenSaid && said.length === saidBefore && draft.when_date && draft.when_time) said.push(`Needed by ${whenText(`${draft.when_date}T${draft.when_time}`)}.`);

  if (!understood && GREETING.test(norm(text))) { draft.ask = "items"; return { reply: draft.lines.length ? "Hello! What else do you need?" : "Hello! What item do you need?", draft }; }
  if (!understood) said.unshift("Sorry, I did not get that.");
  return { reply: next(data, draft, said), draft };
}

/** The items as a numbered list; with the data, each says what the store has, or that it is not on the item list. */
const itemOf = (data: RequestData, name: string, unit: string) => { const same = data.items.filter((i) => sameName(i.name, name)); return same.find((i) => knownUnit(i.unit) === unit) || same[0]; };
function numbered(d: RequestDraft, data?: RequestData) {
  const site = data?.sites.find((s) => s.id === d.site_id);
  return d.lines.map((l, i) => {
    const item = data && itemOf(data, l.description, l.unit);
    const free = item && site ? item.free[site.id] || 0 : 0;
    const note = !data ? "" : !item ? " (not on the item list)" : free > 0 ? ` (${site!.store} has ${qtyFmt(free)}${knownUnit(item!.unit) === l.unit ? "" : ` ${item!.unit}`})` : "";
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

/** 1 for "add 10 bags", "10 more", -1 for "5 less", 0 when the number is the new quantity. */
const moreOrLess = (p: string) => (/\d\s*(?:[a-z²³]+\s+)?less\b/.test(p) ? -1 : /\b(?:more|another|extra|additional)\b(?! than)/.test(p) && !/\b(?:no|not) more\b/.test(p) || (/\badd\b/.test(p) && !CHANGE.test(p)) ? 1 : 0);

function addLine(data: RequestData, draft: RequestDraft, name: string, qty: number | null, unit: string | null, said: string[], more = 0, asked = false) {
  const units = unitsOf(data, name);
  const old = draft.lines.find((l) => sameName(l.description, name));
  // A unit the store does not keep this item in is asked about: 20 kg of nails is not 20 boxes of nails.
  const wrong = !!unit && qty !== null && units.length > 0 && !keptUnit(unit, units);
  const u = (unit && (units.length ? keptUnit(unit, units) : UNITS.includes(unit) ? unit : null)) || old?.unit || units[0] || "pcs";
  const item = itemOf(data, name, u);
  if (wrong) { said.push(`The store keeps ${item.name} in ${units.map((x) => unitWord(x, null)).join(" or ")}, not ${unitWord(unit!, null)}.`); qty = null; }
  if (old) {
    const had = old.qty, hadUnit = old.unit;
    // "10 more bags" is added to the 20 already there.
    if (had && qty !== null && more && u === old.unit) {
      const sum = Math.round((had + more * qty) * 1e6) / 1e6;
      if (sum <= 0) { said.push(`${old.description} is ${qtyFmt(had)} ${unitWord(u, had)} now. To take it off, say "remove ${shortName(old.description)}".`); return; }
      qty = sum;
    }
    if (qty !== null || wrong) old.qty = qty;
    old.unit = u;
    said.push(!old.qty ? "" : had === null ? `${lineText(old)}.` : (had === old.qty && hadUnit === u) || (asked && !more) ? `Changed to ${lineText(old)}.` // the summary shows it
      : `${old.description} changed from ${qtyFmt(had)} to ${qtyFmt(old.qty)} ${unitWord(u, old.qty)}.`);
    return;
  }
  if (draft.lines.length >= MAX_LINES) { said.push(`One request can have ${MAX_LINES} items, so ${name} was not added. Send this one, then start another.`); return; }
  const line = { description: name, unit: u, qty: qty && qty > 0 ? qty : null, is_tool: item ? item.tool : false, purpose: null };
  draft.lines.push(line);
  const site = data.sites.find((s) => s.id === draft.site_id);
  const free = item && site ? item.free[site.id] || 0 : 0;
  if (line.qty) said.push(`Added ${lineText(line)}${item ? "" : " (not on the item list)"}.${free > 0 ? ` ${site!.store} has ${qtyFmt(free)} ${unitWord(knownUnit(item!.unit) || u, free)}.` : ""}`);
  else if (!wrong) said.push(`${name}${item ? "" : " (not on the item list)"}.`);
}

/** The next question, or the read-back, for a draft as it stands. */
export const requestReply = (data: RequestData, draft: RequestDraft): Turn<RequestDraft> => { const d = { ...draft }; return { reply: next(data, d, []), draft: d }; };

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
  if (d.choose) return ask("choose", `Which one do you mean?\n${d.choose.options.map((o, i) => `${i + 1}. ${o}${data.items.some((x) => sameName(x.name, o)) || d.lines.some((l) => sameName(l.description, o)) ? "" : " (not on the item list)"}`).join("\n")}\nSay the number.`);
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
  const keep = said.filter((s) => s && !/^(Added|Changed to|Needed by) /.test(s) && !d.lines.some((l) => s === `${lineText(l)}.` || s === `${l.description}.` || s === `${l.description} (not on the item list).`));
  said.length = 0; said.push(...keep);
  return ready(`Please check your request:\n${numbered(d, data)}\nSite: ${site.name}\nNeeded: ${whenText(d.required_by)}\nSay yes to send it, or press the button below.\nTo add an item, just say it. To remove one, say remove and its number, like "remove 1".`);
}

// ---------------------------------------------------------------- receiving goods

const REJECT_WORDS = /\b(wet|damaged|damage|broken|broke|torn|tear|cracked|crack|leaking|leak|bad|wrong|expired|rejected|reject|returned|return|dented|rusty|rust|crushed|missing seal)\b/;
/** Words about how goods arrived, never the name of an item. */
const ARRIVAL = new Set(["got", "reached", "condition", "count", "counted", "truck", "trucks", "driver", "water", "rain", "corner", "edge", "edges", "side", "inside", "open", "opened", "small", "packing", "short", "shortage", "didnt", "did", "come", "arrive", "unloaded", "unload",
  "checked", "found", "missing", "seal", "they", "them", "from", "because", "remaining", "balance", "rest", "half", "all", "everything", "full", "fully", "complete", "whole", "order", "goods", "delivery", "balance"]);
/** Did not come at all: less received, and nothing was turned away. */
const SHORT = /\b(missing|short|shortage|less|not (?:come|came|received|arrived|here|delivered|found)|didnt (?:come|arrive)|did not (?:come|arrive))\b(?! seal)/;
const rejKey = (w: string) => w.replace(/[^a-z]+/g, "_");
const ALL_WORDS = /\b(all|everything|full|complete|fully|whole order|every thing)\b/;

export const shortName = (d: string) => words(norm(d)).find((w) => /^[a-z]{3,}$/.test(w)) || "bags";
/** "50 bags cement 2 wet" (voice typing has no commas) → "50 bags cement", "2 wet". */
function splitRejects(p: string, names: string[]): string[] {
  const rej = REJECT_WORDS.exec(p);
  if (!rej) return [p];
  const nums: number[] = [];
  for (const m of p.matchAll(/\b\d+(?:\.\d+)?\b/g)) {
    const w = words(p.slice(m.index));
    // Sizes in an item's name are not counts.
    if (!isSize(w, 0) && !names.some((n) => inName(w, 0, words(norm(n))))) nums.push(m.index!);
  }
  const before = nums.filter((i) => i < rej.index), after = nums.filter((i) => i > rej.index);
  const cuts = [...(before.length > 1 ? [before[before.length - 1]] : []), ...(before.length && after.length ? [after[0]] : [])];
  return [0, ...cuts].map((c, i) => p.slice(c, cuts[i]).trim()).filter(Boolean);
}

export function receiveTurn(data: ReceiveData, d: ReceiveDraft, text: string): Turn<ReceiveDraft> {
  const draft: ReceiveDraft = { ...d, lines: d.lines.map((l) => ({ ...l })) };
  const said: string[] = [];
  // "all came except 5 blocks broken" reads like "all came but …".
  let t = norm(text).replace(/\b(?:except(?:ing)?|excluding|other than|apart from)(?: for)?\b/g, " but ");
  if (!data.pos.length) return { reply: "Nothing is expected at your store right now. Do not unload. Check the LPO number on the delivery note, or call purchasing.", draft };
  if (RESTART.test(t)) return { reply: "OK, starting again. Which delivery has arrived? Tell me the LPO number or the supplier.", draft: { po_id: data.pos.length === 1 ? data.pos[0].id : null, location: null, dn_ref: null, lines: [], ask: null } };
  let understood = false;
  let all = false; // "everything came"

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
  const dn = /\b(?:dn|d n|do|delivery note|note)\s*(?:no|number)?\s*(?:is|was|to|[:#-])?\s*([a-z]*\s?\d[\d/-]*)\b/.exec(t);
  if (dn) { draft.dn_ref = dn[1].replace(/\s/g, "").toUpperCase(); t = t.replace(dn[0], " "); understood = true; said.push(`Delivery note ${draft.dn_ref} noted.`); }

  // Where it was put
  t = t.replace(/^\s*(?:no|not)\s+(?:in|at)?\s*[a-z][a-z0-9 ]*?\s*(?:,|\bbut\b|\bits\b|\bit is\b)\s*(?=\S)/, " ");
  t = t.replace(/^\s*(?:note|notes|remark|remarks|ps|please note)\s*[:-]?\s+(?!no\b|number\b|\d)/, " ");
  // "main store bay 2" when it asked for the place: all of it is the place.
  const spot = draft.ask === "location" ? /^\s*(?:its\s+)?(?:(?:in|at|near)\s+)?(?:the\s+)?((?:block|villa|building|tower|floor|gate|container|warehouse)\s+[a-z0-9]+)\s*$/.exec(t) : null; // "block 5"
  const asPlace = spot || draft.ask === "location" && !/\d+\s*(?:pcs|pieces|bags?|nos?|units?|kg|tons?|rolls?|sheets?)\b/.test(t) && !REJECT_WORDS.test(t) && !NO.test(t) && !saysYes(t) && !rank(words(t), P.lines.map((l) => ({ name: l.description }))).length
    && !new RegExp(`\\b${MONTH_RE}\\s+\\d{4}\\b`).test(t) && (itemWords(t).length || /\b(store|site|gate|main|yard|floor|room|shed|area)\b/.test(t)) // not "only 45", "100 cement" or "june 2027"
    ? /^\s*(?:its\s+|it is\s+)?(?:(?:in|at|on|inside)\s+)?(?:the\s+)?([a-z][a-z0-9 ]*\d[a-z0-9 ]*)$/.exec(t) : null;
  const locRe = /\b(?:kept|keep|keeping|put|putting|placed|place|stored|store it|unloaded|stacked|left)\s+(?:it|them|all|everything|the goods|it all)?\s*(?:in|at|on|inside|near|beside|under|into)\s+(?:the\s+)?([a-z0-9 ]+?)(?=,|\.|$|\band\b)/;
  // "location JVC store", "change the place to bay 2", "move it to JVC", "not KBC, JVC" (when it asks or reads back).
  const locRe2 = /\b(?:location|place|placed|kept|stored|store location|bay|zone)\s*(?:is|was|should be|to|:|-)?\s*(?:changed?\s*to\s*)?(?:in|at|on)?\s*(?:the\s+)?([a-z0-9][a-z0-9 ]*?)(?=,|\.|$|\band\b)/;
  const locRe3 = /\b(?:change|changed|move|moved|shift|shifted|correct|correction|update|make)\s+(?:the\s+)?(?:location|place|it|them|goods|everything|all)?\s*(?:to|as|at|into|in)\s+(?:the\s+)?([a-z0-9][a-z0-9 ]*?)(?=,|\.|$|\band\b)/;
  const bay = /\b((?:[a-z]+\s+store\s+)?(?:bay|zone)\s+[a-z0-9]+)\b/;
  const lm = locRe.exec(t) || locRe3.exec(t) || (asPlace && !/\b(location|place|placed|kept|stored|put)\b/.test(t) ? asPlace : null) || (!/\b(location|place|placed|kept|stored)\b/.test(t) && !/\d+\s*(?:pcs|pieces|bags?|nos?|units?)\b/.test(t) ? bay.exec(t) : null) || (/\b(location|place|placed|kept|stored|bay|zone)\b/.test(t) && !/\d+\s*(?:pcs|pieces|bags?|nos?|units?)\b/.test(t) ? locRe2.exec(t) : null);
  if (lm && /^(it|them|all|everything|here|there)$/.test(lm[1].trim())) { /* no real place said */ }
  else if (lm) { draft.location = titleCase(lm[1].trim()); t = t.replace(lm[0], " "); understood = true; }
  else {
    const zone = P.zones.find((z) => new RegExp(`\\b${norm(z).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(t));
    // "50 cement at main store near gate 2"
    const tail = zone ? null : /\d[^,]*?\s(?:at|in|inside|near)\s+(?:the\s+)?([a-z][a-z0-9 ]*?)\s*(?=,|$)/.exec(t);
    if (zone) { draft.location = zone; t = t.replace(norm(zone), " "); understood = true; }
    else if (tail && /\b(store|bay|zone|rack|gate|yard|room|container|floor|shed|area|warehouse|block|villa)\b/.test(tail[1]) && !rank(words(tail[1]).filter((x) => x !== "block"), P.lines.map((l) => ({ name: l.description }))).length) {
      draft.location = titleCase(tail[1]);
      t = t.replace(new RegExp(`\\s(?:at|in|inside|near)\\s+(?:the\\s+)?${tail[1]}\\s*(?=,|$)`), " ");
      understood = true;
    }
  }

  // Expiry / batch dates
  const askLine = draft.ask?.startsWith("expiry:") ? Number(draft.ask.slice(7)) : 0;
  const monthOnly = new RegExp(`^\\s*${MONTH_RE}\\s+\\d{4}\\s*$`).test(t); // "june 2027" can only be the date on the bags
  if (askLine || monthOnly || /\b(expiry|expire|expires|exp|batch|manufactured|mfg|made)\b/.test(t)) {
    const date = takeExpiry(t);
    const target = draft.lines.find((l) => l.po_line_id === askLine) || draft.lines.find((l) => P.lines.find((x) => x.id === l.po_line_id)?.has_expiry && (l.qty || 0) > 0 && !l.expiry_date && !l.batch_date);
    if (date && target) {
      const batch = /\b(batch|manufactured|mfg|made)\b/.test(t);
      // The same item on two LPO lines has one date.
      const pl = P.lines.find((x) => x.id === target.po_line_id)!;
      for (const l of draft.lines) {
        const other = P.lines.find((x) => x.id === l.po_line_id)!;
        if (l === target || (sameName(other.description, pl.description) && other.has_expiry && !l.batch_date && !l.expiry_date)) { if (batch) l.batch_date = date; else l.expiry_date = date; }
      }
      said.push(`Noted the ${target.batch_date === date ? "batch" : "expiry"} date.`);
      understood = true;
      t = "";
    }
  }

  const line = (id: number) => { let l = draft.lines.find((x) => x.po_line_id === id); if (!l) { l = { po_line_id: id, qty: null, rejected: null, reject_reason: null, batch_date: null, expiry_date: null }; draft.lines.push(l); } return l; };

  // Item by item
  const prev = draft.ask || "";
  let last: number | null = prev.startsWith("qty:") || prev.startsWith("reason:") ? Number(prev.split(":")[1]) : null;
  const touched = new Set<number>();
  const short = new Set<number>(); // "10 missing"
  const rejected = new Set<number>();
  const others: string[] = []; // things said that are not on this LPO
  let unclear = ""; // a question to ask before anything can be saved
  let unclearAsk = "lines";
  let options: number[] = []; // the LPO lines to choose from, as tap buttons
  type Pl = (typeof P.lines)[number];
  // Two LPO lines of the same thing (one per request) are filled together, in order.
  const groupOf = (pl: Pl) => P.lines.filter((x) => sameName(x.description, pl.description) && x.unit === pl.unit);
  const setQty = (pl: Pl, qty: number) => {
    const g = groupOf(pl);
    let over = qty;
    g.forEach((x, i) => {
      const take = i === g.length - 1 ? over : Math.min(over, x.rest);
      over = Math.round((over - take) * 1e6) / 1e6;
      line(x.id).qty = g.length > 1 && take === 0 && qty > 0 ? null : take;
      touched.add(x.id);
    });
  };
  // "water" and "steel" are items when this LPO has them, also when the supplier is called Gulf Steel.
  const lineWords = new Set(P.lines.flatMap((l) => toksOf(l.description)));
  const ignore = new Set([...words(norm(`${P.supplier} ${P.number} ${P.store}`)), ...ARRIVAL].filter((x) => !lineWords.has(x)));
  const mine = (p: string) => itemWords(p.replace(new RegExp(REJECT_WORDS, "g"), " ")).filter((x) => !ignore.has(x));
  const units = (pl: Pl) => { const u = knownUnit(pl.unit); return u ? [u] : []; };
  const onLpo = P.lines.map((l) => l.description);
  // Still open from the last message: "which one is it?" (which:200) or "which item was torn?" (rej_torn:2).
  const open = /^(which|rej_([a-z]+)):(\d+)$/.exec(prev);
  const openIds = draft.line_options || [];
  draft.line_options = null;
  if (open) {
    const names = openIds.map((id) => ({ id, name: P.lines.find((x) => x.id === id)?.description || "" })).filter((x) => x.name);
    const w = words(t);
    const alone = !itemWords(t).length && !w.some((x) => x in UNIT_WORDS);
    const size = sizesIn(w);
    const bySize = alone && size.length ? names.filter((x) => { const n = toksOf(x.name); return sizesIn(n).includes(size[0]); }) : [];
    const i = bySize.length === 1 ? names.indexOf(bySize[0]) : alone && !size.length && !NO.test(t) ? pickIndex(t, names.length) : null;
    const hit = i !== null ? names[i] : null;
    // The answer is written with the number and the item, and read below like any other.
    if (hit) t = `${open[3] === "0" ? "" : `${open[3]} `}${norm(hit.name)}${open[2] ? ` ${open[2]}` : ""}`;
    else if (open[2] && names.length && !/\d/.test(t) && !REJECT_WORDS.test(t)) { const b = matchFit(t, names).best; if (b) t = `${open[3] === "0" ? "" : `${open[3]} `}${norm(b.name)} ${open[2]}`; }
  }
  /** Lines counted in this unit, when they are all one item: "2 bags torn" is the cement when only cement is in bags. */
  const byUnit = (u: string | null) => { const g = u ? P.lines.filter((x) => keptUnit(u, units(x))) : []; return g.length && groupOf(g[0]).length === g.length ? g[0] : null; };
  const rejWord = new Set(words(t).filter((x) => REJECT_WORDS.test(x)));
  for (const p of pieces(t).flatMap((x) => splitRun(x, onLpo, new Set([...ignore, ...rejWord]))).flatMap((x) => splitRejects(x, onLpo))) {
    const m = matchFit(p, P.lines.map((l) => ({ ...l, name: l.description })), new Set([...ignore, ...rejWord]));
    const rej = REJECT_WORDS.exec(p);
    let pl: Pl | null = m.best ? P.lines.find((x) => x.id === m.best!.id)! : null;
    // "5 ton 16 mm": the size alone says which one.
    if (!pl && !mine(p).length) {
      const size = sizesIn(words(p));
      const g = size.length ? P.lines.filter((x) => sizesIn(toksOf(x.description)).includes(size[0])) : [];
      if (g.length && groupOf(g[0]).length === g.length) pl = g[0];
    }
    if (!pl && m.ties.length) {
      // The same item on several lines is one thing; different ones are asked about, unless the unit said tells them apart.
      const said = qtyUnit(p).unit;
      const names = m.ties.filter((x, _, a) => a.every((y) => sameName(y.name, x.name)) && said && keptUnit(said, units(x)));
      const one = m.ties.every((x) => sameName(x.name, m.ties[0].name) && x.unit === m.ties[0].unit) ? m.ties[0] : names[0] && names.every((x) => x.unit === names[0].unit) ? names[0] : null;
      if (one) pl = P.lines.find((x) => x.id === one.id)!;
      else if (/\d/.test(p) || rej) {
        const opts = [...new Set(m.ties.map((x) => m.ties.every((y) => sameName(y.name, x.name)) ? `${x.description} (${unitWord(x.unit, null)})` : x.description))];
        const q = amountFor(p, opts.join(" "), []).qty;
        if (!unclear) {
          options = m.ties.map((x) => x.id);
          if (rej) unclearAsk = `rej_${rejKey(rej[1])}:${q !== null && Number.isInteger(q) ? q : 0}`;
          else if (q !== null && Number.isInteger(q)) unclearAsk = `which:${q}`;
        }
        unclear ||= `Which one is it: ${opts.join(" or ")}?`;
        understood = true;
        continue;
      }
    }
    if (!pl && mine(p).length) {
      // It has a name of its own, and that is not on this LPO: never written on another line.
      if (prev.startsWith("reason:") && !/\d/.test(p)) { line(Number(prev.slice(7))).reject_reason = titleCase(nameWords(p).join(" ")); understood = true; }
      else if (amountFor(p, "", []).qty !== null) {
        others.push(spokenName(p.replace(new RegExp(REJECT_WORDS, "g"), " ")) || titleCase(mine(p).join(" ")));
        // "50 cement ultratech": perhaps the cement on this LPO, so it is asked before anything is saved.
        const near = [...new Set(m.near.map((x) => x.description))];
        if (near.length) unclear ||= `If you mean ${near.join(" or ")}, say it by that name, for example "${qtyFmt(amountFor(p, near[0], []).qty || 50)} ${shortName(near[0])}". If not, say no.`;
        understood = true;
      }
      continue;
    }
    // "white cement did not come", "no white cement", "remove the blocks": none of it.
    if (pl && !rej && !/\d/.test(p) && /\b(no|not|none|remove|delete|without|didnt|did not|missing)\b/.test(p) && !open) {
      for (const x of groupOf(pl)) { line(x.id).qty = 0; line(x.id).rejected = null; line(x.id).reject_reason = null; touched.add(x.id); short.add(x.id); }
      last = pl.id; understood = true;
      continue;
    }
    // "Everything came"
    if (!rej && ALL_WORDS.test(p) && !/\d/.test(p) && (/\b(came|arrived|received|delivered|here|ok|good|fine|got)\b|^\s*(all|everything)\s*$/.test(p) || pl)) {
      const g = pl ? groupOf(pl) : P.lines;
      for (const x of g) { line(x.id).qty = x.rest; touched.add(x.id); }
      if (!pl) { said.push("All items noted as arrived."); all = true; }
      if (g.length === 1) last = g[0].id;
      understood = true;
      continue;
    }
    if (!pl) pl = P.lines.length === 1 || groupOf(P.lines[0]).length === P.lines.length ? P.lines[0] : last ? P.lines.find((x) => x.id === last) || null : null;
    // "only 45", after "50 cement": the one item counted so far.
    if (!pl) { const c = P.lines.filter((x) => { const l = draft.lines.find((y) => y.po_line_id === x.id); return l && (l.qty || l.rejected); }); if (c.length && groupOf(c[0]).length >= c.length && c.every((x) => groupOf(c[0]).includes(x))) pl = c[0]; }
    const saidUnit = qtyUnit(p).unit;
    if (saidUnit && (!pl || !keptUnit(saidUnit, units(pl)))) pl = byUnit(saidUnit) || pl;
    const { qty, unit } = pl ? amountFor(p, pl.description, units(pl)) : qtyUnit(p);
    if (!pl) {
      if (rej && !unclear) { unclearAsk = `rej_${rejKey(rej[1])}:${qty !== null && Number.isInteger(qty) ? qty : 0}`; const inUnit = unit ? P.lines.filter((x) => keptUnit(unit, units(x))) : []; options = (inUnit.length ? inUnit : P.lines).map((x) => x.id); }
      if (qty !== null || rej) { unclear ||= rej ? `Which item was ${rej[1]}? Say it with its name, for example 2 ${shortName((P.lines.find((x) => x.id === options[0]) || P.lines[0]).description)} ${rej[1]}.` : "Which item is that? Say the number with its name."; understood = true; }
      continue;
    }
    if (qty !== null && unit && units(pl).length && !keptUnit(unit, units(pl))) {
      // Kilos are not bags: ask, never write one as the other.
      unclear ||= `This LPO counts ${pl.description} in ${unitWord(units(pl)[0], null)}, not ${unitWord(unit, null)}. How many ${unitWord(units(pl)[0], null)} ${rej ? "were turned away" : "arrived in good condition"}?`;
      unclearAsk = rej ? "lines" : `qty:${pl.id}`;
      last = pl.id; understood = true;
      continue;
    }
    if (!rej && qty !== null && SHORT.test(p)) {
      // "all came but 10 blocks missing": 10 less, never 10 received.
      const g = [...groupOf(pl)].reverse();
      const came = g.reduce((n, x) => n + (draft.lines.find((l) => l.po_line_id === x.id)?.qty || 0), 0);
      // "45 came, 5 missing" of 50: the 45 already says it.
      if (came > 0 && came + qty <= g.reduce((n, x) => n + x.rest, 0) + 1e-9) { last = pl.id; understood = true; continue; }
      if (came >= qty) {
        let less = qty;
        for (const x of g) { const l = draft.lines.find((y) => y.po_line_id === x.id); if (!l?.qty) continue; const cut = Math.min(l.qty, less); l.qty = Math.round((l.qty - cut) * 1e6) / 1e6; less -= cut; touched.add(x.id); short.add(x.id); }
      } else { unclear ||= `How many ${unitWord(units(pl)[0] || pl.unit, null)} of ${pl.description} did arrive in good condition?`; if (unclearAsk === "lines") unclearAsk = `qty:${pl.id}`; }
      last = pl.id; understood = true;
      continue;
    }
    if (rej) {
      // "50 came, 2 wet": the good quantity is what came minus what was turned away.
      const g = groupOf(pl);
      const from = qty !== null ? [...g].reverse().find((x) => touched.has(x.id) && (line(x.id).qty || 0) >= qty) : null;
      const l = line((from || g.find((x) => (line(x.id).rejected || 0) > 0) || pl).id);
      const before = l.rejected || 0;
      if (qty !== null) l.rejected = qty;
      // Corrected later ("no, 3 wet"), or more than the LPO still expects: the good quantity changes with it.
      if (qty !== null && !from && (l.qty || 0) > 0 && !rejected.has(l.po_line_id)) {
        const rest = P.lines.find((x) => x.id === l.po_line_id)!.rest;
        const good = before ? l.qty! + before - qty : l.qty! + qty > rest + 1e-9 ? rest - qty : l.qty!;
        l.qty = Math.max(0, Math.round(good * 1e6) / 1e6);
      }
      l.reject_reason = titleCase(rej[1]);
      rejected.add(l.po_line_id);
      if (qty !== null && from) l.qty = Math.round((l.qty! - qty) * 1e6) / 1e6;
      if (l.qty === null && qty !== null) l.qty = 0;
      understood = true;
    } else if (qty !== null) {
      setQty(pl, qty);
      understood = true;
    } else if (prev.startsWith("which:") && !/\d/.test(p)) { // "hollow", after "200 blocks"
      setQty(pl, Number(prev.slice(6)));
      understood = true;
    } else if (prev.startsWith("reason:") && Number(prev.slice(7)) === pl.id && nameWords(p).length) {
      line(pl.id).reject_reason = titleCase(nameWords(p).join(" "));
      understood = true;
    }
    last = pl.id;
  }
  if (others.length) said.push(`I did not count ${[...new Set(others)].map((x) => `"${x}"`).join(" or ")}: not on this LPO.`);
  if (!understood && draft.ask === "ready" && /^\s*(?:no|nope|nah|not|wrong|not correct|not right|change|edit)\s*$/.test(t)) {
    return { reply: "OK. What should I change? Say a quantity, for example 450 pcs, the place, for example placed at main store bay 2, or the delivery note number.", draft: { ...draft, ask: "ready" } };
  }
  if (!understood && (draft.ask === "location" || (draft.ask === "ready" && /^\s*(?:(?:no|nope|not)\b\s*,?\s*)?(?:(?:its|it is|it was|they are|kept|put)\b\s*)?(?:at|in|to)?\s*\S/.test(t) && /^\s*(?:no|nope|not|its|it is|it was|they are|kept|put|at|in|to)\b/.test(t))) && t.trim() && !/\d/.test(t) && !rank(words(t), P.lines.map((l) => ({ name: l.description }))).length) {
    draft.location = titleCase(t.replace(/^\s*(?:(?:no|nope|not)\b\s*,?\s*)?(?:(?:its|it is|it was|they are|kept|put)\b\s*)?/, "").replace(/^\s*(in|at|on|inside|to|the)\s+/g, "").replace(/^\s*the\s+/, "").trim());
    understood = true;
  }
  for (const l of draft.lines) {
    const pl = P.lines.find((x) => x.id === l.po_line_id)!;
    if (!l.qty && !l.rejected && groupOf(pl).length > 1) continue;
    if ((touched.has(l.po_line_id) && !all) || short.has(l.po_line_id) || rejected.has(l.po_line_id)) said.push(`${pl.description}: ${qtyFmt(l.qty || 0)} ${pl.unit} good${l.rejected ? `, ${qtyFmt(l.rejected)} rejected${l.reject_reason ? ` (${l.reject_reason.toLowerCase()})` : ""}` : ""}.`);
  }

  // What next. Not understood while it waits for a number, a reason or a date: that same question is asked again.
  if (!understood && /^(qty|reason|expiry):/.test(prev) && !unclear) { said.unshift("Sorry, I did not get that."); understood = true; }
  const head = said.join(" ");
  const ask = (key: string, q: string) => { draft.ask = key; return { reply: `${head ? `${head} ` : ""}${q}`, draft }; };
  // A place or a delivery note does not answer "which one is it?": it is asked again, so nothing is lost before saving.
  const answered = [...touched, ...rejected].some((id) => !openIds.length || openIds.includes(id));
  if (open && !unclear && !NO.test(t) && !answered) {
    const n = open[3] === "0" ? "" : `${qtyFmt(Number(open[3]))} `;
    draft.line_options = openIds.length ? openIds : null;
    return ask(prev, open[2] ? `Which item was ${open[2].replace(/_/g, " ")}? Say its name, or say no.` : `Which item are the ${n}? Say its name, or say no.`.replace(" ?", "?"));
  }
  if (open && NO.test(t)) understood = true;
  if (!understood && !saysYes(text) && !(prev === "lines" && NO.test(t))) {
    if (draft.ask === "ready") return ask("ready", `Sorry, I did not get that. Say yes to save it, or tell me what to change: a quantity (for example ${qtyFmt(P.lines[0].rest)} ${P.lines[0].unit}), the place (for example "placed at main store bay 2"), or the delivery note number.`);
    if (draft.ask === "location") return ask("location", "Sorry, I did not get that. Where did you put the goods? Just say the place, for example main store bay 2.");
    return ask(draft.ask || "lines", "Sorry, I did not get that. Say how many of each item arrived in good condition, for example 50 bags cement.");
  }
  // "How many bags of cement?", and only the place was said: the cement is still asked for.
  const waiting = prev.startsWith("qty:") && !unclear && understood && !NO.test(t) ? P.lines.find((x) => x.id === Number(prev.slice(4))) : null;
  if (waiting && P.lines.length > 1 && !touched.has(waiting.id) && groupOf(waiting).every((x) => { const l = draft.lines.find((y) => y.po_line_id === x.id); return !l || (l.qty === null && !l.rejected); }))
    return ask(prev, `How many ${unitWord(units(waiting)[0] || waiting.unit, null)} of ${waiting.description} arrived in good condition? Say 0 if none came.`);
  if (unclear) { draft.line_options = options.length > 1 ? options : null; return ask(unclearAsk, unclear); }
  const counted = draft.lines.filter((l) => (l.qty || 0) > 0 || (l.rejected || 0) > 0);
  const over = draft.lines.find((l) => (l.qty || 0) > P.lines.find((x) => x.id === l.po_line_id)!.rest + SHOWN);
  if (over) { const pl = P.lines.find((x) => x.id === over.po_line_id)!; return ask(`qty:${pl.id}`, `Only ${qtyFmt(groupOf(pl).reduce((n, x) => n + x.rest, 0))} ${pl.unit} ${pl.description} is still to come on this LPO. How many arrived in good condition?`); }
  if (!counted.length) {
    if (P.lines.length === 1) return ask(`qty:${P.lines[0].id}`, `How many ${unitWord(knownUnit(P.lines[0].unit) || P.lines[0].unit, null)} of ${P.lines[0].description} arrived in good condition?`);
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

/** "10 wheel barrows" is an amount, not the tool, when the item spoken of is also counted in wheelbarrows. asked: the item of the open question. */
function barrows(t: string, asked: { alt_unit?: string | null }[], items: { name: string; alt_unit?: string | null }[]): string {
  const w = words(t), by = (i: { alt_unit?: string | null }) => i.alt_unit === "wheelbarrow";
  const named = items.some((i) => by(i) && words(norm(i.name)).some((x) => /^[a-z]{3,}$/.test(x) && !/^(wheel|barrows?)$/.test(x) && !FILLER.has(x) && !(x in UNIT_WORDS) && w.some((y) => sameWord(y, x))));
  return asked.some(by) || named ? t.replace(/(\d) wheel barrows?\b/g, "$1 wheelbarrows") : t;
}

// ---------------------------------------------------------------- stock

const ASK_RE = /\b(how much|how many|do we have|is there|are there|stock of|balance|left|available|in stock|whats the stock|what is the stock|check)\b/;
const LOW_RE = /\b(low|running out|run out|reorder|finish(?:ed|ing)?|short|less stock|empty)\b/;
const MINUS: [RegExp, string][] = [
  [/\b(broke|broken|damaged|damage|cracked|torn|wet|spoiled|leaking|leaked|rusted)\b/, "Damaged"], [/\b(lost|missing|stolen)\b/, "Lost"], [/\b(used|consumed|use)\b/, "Used on site"],
  [/\b(expired)\b/, "Expired"], [/\b(wasted|waste)\b/, "Wasted"], [/\b(take off|remove|minus|less|reduce|subtract|deduct|gave|given)\b/, ""],
];
/** Words about a stock change, never a sign of another item. */
const STOCK_WORDS = new Set(["used", "consumed", "use", "broke", "broken", "damaged", "damage", "cracked", "torn", "wet", "spoiled", "leaking", "leaked", "rusted", "lost", "missing", "stolen", "expired", "wasted", "waste", "take", "off", "remove", "minus", "subtract",
  "deduct", "gave", "given", "found", "returned", "extra", "count", "counted", "counting", "physically", "physical", "actual", "stock", "reason", "store", "because", "work", "labour", "workers", "balance", "left"]);
const PLUS: [RegExp, string][] = [[/\b(found)\b/, "Found"], [/\b(returned|got back|came back)\b/, "Returned"], [/\b(add|extra|plus|increase)\b/, ""]];

export function stockTurn(data: StockData, d: StockDraft, text: string): Turn<StockDraft> {
  const draft: StockDraft = { ...d, options: null };
  let t = barrows(norm(text), data.items.filter((i) => i.id === d.item_id), data.items);
  const blank: StockDraft = { kind: null, item_id: null, site_id: null, qty: null, reason: null, ask: null };
  // The answer to "which item do you mean?": its number in the list, or yes when there was only one.
  const asked = /^item(_off)?$/.test(d.ask || "");
  const opts = asked ? (d.options || []).map((id) => data.items.find((i) => i.id === id)).filter((i) => !!i) : [];
  const at = opts.length === 1 && saysYes(text) ? 0 : opts.length && !itemWords(t).length && !words(t).some((x) => x in UNIT_WORDS) && !sizesIn(words(t)).length ? pickIndex(t, opts.length) : null;
  const chosen = at !== null ? opts[at] : opts.length && itemWords(t).length ? matchFit(t, opts).best : null;
  if (chosen && at !== null) t = norm(chosen.name);
  if (asked && !chosen && opts.length && NO.test(t) && !/\d/.test(t)) return { reply: "OK, nothing is changed. Say the item by its name as it is on the item list.", draft: blank };
  if (d.ask === "ready" && NO.test(t) && !itemWords(t).length && !/\d/.test(t)) return { reply: "OK, nothing is saved yet. Say the right number, or tell me a different change.", draft: { ...draft, ask: "ready" } };
  if (RESTART.test(t)) return { reply: "OK. Ask me about stock, or tell me a count or a change.", draft: blank };
  const changeable = data.stores.filter((s) => s.canChange);
  const storeIn = (txt: string) => {
    const w = words(txt).filter((x) => !["store", "site", "project", "school"].includes(x));
    return data.stores.find((s) => words(norm(`${s.store} ${s.name}`)).filter((x) => x.length >= 3 && !["store", "site", "project", "school"].includes(x)).some((x) => w.some((y) => sameWord(y, x)))) || null;
  };
  const m = chosen ? { best: chosen, ties: [] } : matchName(words(t), data.items);
  let item = m.best || (draft.item_id ? data.items.find((i) => i.id === draft.item_id) || null : null);
  /** Stores that have ever held this item (a store that never kept it is left out of answers). */
  const kept = (it: StockData["items"][number]) => data.stores.filter((s) => s.id in it.bal);
  const balances = (it: StockData["items"][number]) => {
    const k = kept(it);
    return k.length ? k.map((s) => `${qtyBoth(it, it.bal[s.id] || 0)} at ${s.store}`).join(", and ") : "none in any store";
  };

  // "What is running low?"
  if (LOW_RE.test(t) && !m.best && !/\d/.test(t)) {
    const low = data.items.flatMap((i) => kept(i).filter((s) => (i.bal[s.id] || 0) <= i.reorder && i.reorder > 0).map((s) => ({ i, s })));
    if (!low.length) return { reply: "Nothing is at or below its reorder level.", draft: blank };
    return { reply: `${low.length} running low: ${low.slice(0, 6).map(({ i, s }) => `${i.name}, ${qtyFmt(i.bal[s.id] || 0)} ${i.unit} at ${s.store}`).join(". ")}${low.length > 6 ? `, and ${low.length - 6} more` : ""}.`, draft: blank };
  }
  const minus = MINUS.find(([re]) => re.test(t));
  const plus = PLUS.find(([re]) => re.test(t));
  const isCount = /\b(count|counted|counting|physically|actual|actually|total is|there are|there is|we have|i have|its|it is|now)\b/.test(t) && !ASK_RE.test(t);
  const change = !ASK_RE.test(t) && !!(minus || plus || isCount || draft.kind);
  // "5 white cement damaged" when only OPC cement is on the list: asked, never taken off the other one.
  const aside = new Set([...STOCK_WORDS, ...data.stores.flatMap((s) => words(norm(`${s.store} ${s.name}`)))]);
  let ties = !item && opts.length && !m.ties.length && !/\d/.test(t) ? opts : m.ties; // not answered yet: the same choice again
  if (m.best && !chosen && change && !fits(m.best.name, t, aside)) ties = [m.best];
  if (ties.length) {
    // "5 rolls": only the ones kept in rolls.
    const u = qtyUnit(t).unit;
    const same = u ? ties.filter((x) => { const k = [x.unit, hasAlt(x) ? x.alt_unit! : ""].map(knownUnit).filter((y): y is string => !!y); return !!keptUnit(u, k); }) : [];
    if (same.length && ties.length > 1) ties = same;
    if (ties.length === 1 && m.ties.length) { item = ties[0]; ties = []; }
  }
  const whichItem = ties.length === 1 ? `Do you mean ${ties[0].name}? Say yes, or say the name as it is on the item list.` : `Which item do you mean? ${ties.map((x, i) => `${i + 1}: ${x.name}`).join(". ")}. Say the number or the name.`;
  if (ties.length) {
    item = null; draft.item_id = null; draft.options = ties.map((x) => x.id);
    if (!change) return { reply: whichItem, draft: { ...draft, ask: "item" } };
  }
  const plain = t.replace(new RegExp(`\\b${MONTH_RE}\\b`, "g"), " ");
  const units = [...new Set((item ? [item] : ties).map((x) => knownUnit(x.unit)).filter((u): u is string => !!u))];
  // Kept in m³, given out in wheelbarrows: either one may be said.
  const it1 = item || (ties.length === 1 ? ties[0] : null); // also while it still asks "do you mean …?"
  const second = it1 && hasAlt(it1) ? knownUnit(it1.alt_unit!) : null;
  let { qty, unit } = item || ties.length ? amountFor(plain, (item || ties[0]).name, second ? [...units, second] : units) : qtyUnit(plain);
  let alt = !!d.alt && it1?.id === d.item_id;
  if (it1 && second && qty !== null) {
    // "10 wheelbarrows", then "no, 12": 12 wheelbarrows, not 12 m³.
    alt = unit ? !keptUnit(unit, units) && !!keptUnit(unit, [second]) : alt;
    if (alt) { qty = fromAlt(it1, qty); unit = units[0] ?? null; }
  }
  // Several items to choose from, and the unit is not what all of them are kept in: how many is asked after the choice.
  const unsure = !item && ties.length > 1 && !!unit && ties.some((x) => { const k = knownUnit(x.unit); return !!k && !keptUnit(unit!, [k]); });

  // A question about stock
  if (item && (ASK_RE.test(t) || (qty === null && !minus && !plus && !isCount && !draft.kind))) {
    const store = storeIn(t);
    const where = store ? `${qtyBoth(item, item.bal[store.id] || 0)} at ${store.store}` : balances(item);
    const low = (store ? [store] : kept(item)).filter((s) => item.reorder > 0 && (item.bal[s.id] || 0) <= item.reorder);
    return { reply: `${item.name}: ${where}.${low.length ? ` ${low.map((s) => s.store).join(" and ")} ${low.length > 1 ? "are" : "is"} at or below the reorder level of ${qtyFmt(item.reorder)}.` : ""}`, draft: blank };
  }

  // A change
  if (minus || plus || isCount || draft.kind) {
    if (!draft.kind || minus || plus || isCount) draft.kind = isCount && !minus && !plus ? "count" : "adjust";
    if (item) draft.item_id = item.id;
    if (it1) draft.unit = it1.unit; else delete draft.unit;
    if (alt) draft.alt = true; else delete draft.alt;
    const store = storeIn(t);
    if (store && changeable.some((s) => s.id === store.id)) draft.site_id = store.id;
    else if (changeable.length === 1) draft.site_id = changeable[0].id;
    else if (!draft.site_id && item) {
      // Only one of their stores holds this item: that one (shown on the summary to check).
      const holding = changeable.filter((x) => (item.bal[x.id] || 0) > 0);
      if (holding.length === 1) draft.site_id = holding[0].id;
    }
    // Kilos are not bags: ask, never save one as the other.
    const wrong = (!!item || ties.length > 0) && qty !== null && !!unit && units.length > 0 && !keptUnit(unit, units);
    // "broke some cement", then "5": still 5 off, not 5 more.
    const off = draft.kind === "adjust" && !!minus || draft.kind === "adjust" && (!plus && (/_off$/.test(d.ask || "") || (d.qty || 0) < 0 || MINUS.some(([, why]) => why && why === d.reason)));
    // A new change without a number never keeps the number of the one before it.
    if (wrong || unsure || (qty === null && (draft.kind !== d.kind || ((minus || plus || isCount) && (m.best || ties.length))))) draft.qty = null;
    else if (qty !== null && !(asked && !item && !ties.length && d.qty !== null)) draft.qty = draft.kind === "adjust" ? (off ? -Math.abs(qty) : Math.abs(qty)) : qty;
    // "found 20 cement", then "no, damaged": now 20 off. (An answer to "Why?" never turns it round.)
    if (qty === null && draft.qty && draft.kind === "adjust" && d.ask === "ready" && (minus || plus)) draft.qty = minus ? -Math.abs(draft.qty) : Math.abs(draft.qty);
    const reason = (minus && minus[1]) || (plus && plus[1]) || (draft.kind === "count" ? "Stock count" : null);
    if (reason) draft.reason = reason;
    else if (plus && !minus && MINUS.some(([, why]) => why && why === draft.reason)) draft.reason = null; // "add 3" after "2 damaged": not more because of damage
    else if (draft.ask === "reason" && nameWords(t).length) draft.reason = titleCase(nameWords(t).join(" "));
    if (!changeable.length) return { reply: "You can look at stock, but not change it. Ask a store keeper or a manager.", draft: blank };
    const it = data.items.find((i) => i.id === draft.item_id);
    const st = data.stores.find((s) => s.id === draft.site_id);
    const ask = (key: string, q: string) => { draft.ask = key; if (key.startsWith("qty")) delete draft.alt; return { reply: q, draft }; }; // asked in the main unit
    if (!it) return ask(off ? "item_off" : "item", ties.length ? whichItem : "Which item is it?");
    if (!st) return ask("store", `Which store: ${changeable.map((s) => s.store).join(", or ")}?`);
    if (wrong) return ask(off ? "qty_off" : "qty", `The store keeps ${it.name} in ${unitWord(units[0], null)}, not ${unitWord(unit!, null)}. How many ${unitWord(units[0], null)}?`);
    if (draft.qty === null) return ask(off ? "qty_off" : "qty", draft.kind === "count" ? `How many ${it.unit} of ${it.name} did you count?` : `How many ${it.unit} of ${it.name}?`);
    if (!draft.reason) return ask("reason", draft.qty < 0 ? "Why? For example damaged, lost or used on site." : "Why are you adding it? For example found or returned.");
    draft.ask = "ready";
    const nowBal = it.bal[st.id] || 0;
    const amount = (x: number) => (hasAlt(it) ? qtyBoth(it, x) : qtyFmt(x));
    if (draft.kind === "count") return { reply: `Set ${it.name} at ${st.store} to ${qtyBoth(it, draft.qty)}. It shows ${amount(nowBal)} now. Say yes to save it, or press the button below.`, draft };
    return { reply: `${draft.qty < 0 ? "Take off" : "Add"} ${qtyBoth(it, Math.abs(draft.qty))} of ${it.name} at ${st.store}, reason ${draft.reason.toLowerCase()}. It will be ${amount(nowBal + draft.qty)}. Say yes to save it, or press the button below.`, draft };
  }
  if (GREETING.test(t)) return { reply: "Hello! Ask me about stock, like how much cement we have, or tell me a count or a change.", draft: { ...draft, ask: null } };
  return { reply: "Sorry, I did not get that. Ask like \"how much cement do we have?\", or tell me a change like \"I counted 40 bags of cement\".", draft: { ...draft, ask: null } };
}
